import {
  KeyedSerialExecutor,
  addDateDays,
  assertValidScheduleRule,
  dateOnlyWeekday,
  localDateTimeToUtc,
  localInfo,
  minutesOverlap,
} from "@teacher-manager/domain";
import { getPrisma } from "./db.js";
import { conflict } from "./http-error.js";

export const teacherScheduleSerial = new KeyedSerialExecutor();

export async function withTeacherScheduleLocks<T>(teacherUserIds: string[], task: () => Promise<T>): Promise<T> {
  const keys = [...new Set(teacherUserIds.filter(Boolean))].sort().map(id => `teacher-schedule:${id}`);
  const run = async (index: number): Promise<T> => {
    if (index >= keys.length) return task();
    return teacherScheduleSerial.run(keys[index]!, () => run(index + 1));
  };
  return run(0);
}

export type ScheduleRuleWindow = {
  weekday: number;
  localStartMinutes: number;
  durationMinutes: number;
  startsOn: string;
  endsOn: string;
};

type ConflictOptions = {
  excludeSessionId?: string;
  excludeRuleId?: string;
  excludeGroupId?: string;
};

const dbDateKey = (date: Date) => date.toISOString().slice(0, 10);
const teacherGroupFilter = (teacherUserId: string) => ({
  status: { not: "ARCHIVED" },
  OR: [{ teacherUserId }, { teacherUserId: null }],
});

function instantOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) {
  return aStart < bEnd && bStart < aEnd;
}

function datesTouched(start: Date, end: Date) {
  const keys: string[] = [];
  let cursor = localInfo(start).dateKey;
  const endKey = localInfo(new Date(end.getTime() - 1)).dateKey;
  while (cursor <= endKey && keys.length < 4) {
    keys.push(cursor);
    cursor = addDateDays(cursor, 1);
  }
  return keys;
}

export async function assertTeacherSessionWindowAvailable(
  teacherUserId: string,
  start: Date,
  end: Date,
  options: ConflictOptions = {},
) {
  if (end <= start) throw conflict("TIME_RANGE_INVALID", "نهاية الحصة يجب أن تكون بعد البداية");
  const prisma = getPrisma();
  const explicit = await prisma.scheduledSession.findFirst({
    where: {
      ...(options.excludeSessionId ? { id: { not: options.excludeSessionId } } : {}),
      status: { in: ["SCHEDULED", "OPEN"] },
      scheduledStart: { lt: end },
      scheduledEnd: { gt: start },
      group: teacherGroupFilter(teacherUserId),
    },
    include: { group: true },
  });
  if (explicit) throw conflict("TEACHER_SCHEDULE_CONFLICT", `الموعد يتعارض مع ${explicit.group.name}`);

  const rules = await prisma.groupScheduleRule.findMany({
    where: {
      status: "ACTIVE",
      ...(options.excludeRuleId ? { id: { not: options.excludeRuleId } } : {}),
      group: teacherGroupFilter(teacherUserId),
    },
    include: { group: true },
  });
  for (const dateKey of datesTouched(start, end)) {
    const weekday = dateOnlyWeekday(dateKey);
    for (const rule of rules) {
      if (rule.weekday !== weekday) continue;
      if (options.excludeGroupId && rule.groupId === options.excludeGroupId) continue;
      const ruleStartKey = dbDateKey(rule.startsOn);
      const ruleEndKey = dbDateKey(rule.endsOn);
      if (dateKey < ruleStartKey || dateKey > ruleEndKey) continue;
      const occurrenceStart = localDateTimeToUtc(dateKey, rule.localStartMinutes);
      const occurrenceEnd = new Date(occurrenceStart.getTime() + rule.durationMinutes * 60_000);
      if (instantOverlap(start, end, occurrenceStart, occurrenceEnd)) {
        throw conflict("TEACHER_SCHEDULE_CONFLICT", `الموعد يتعارض مع ${rule.group.name}`);
      }
    }
  }
}

export async function assertTeacherRuleWindowAvailable(
  teacherUserId: string,
  input: ScheduleRuleWindow,
  options: ConflictOptions = {},
) {
  const startDate = new Date(`${input.startsOn}T00:00:00.000Z`);
  const endDate = new Date(`${input.endsOn}T00:00:00.000Z`);
  assertValidScheduleRule({
    weekday: input.weekday,
    localStartMinutes: input.localStartMinutes,
    durationMinutes: input.durationMinutes,
    startsOn: startDate,
    endsOn: endDate,
  });
  const prisma = getPrisma();
  const rules = await prisma.groupScheduleRule.findMany({
    where: {
      status: "ACTIVE",
      weekday: input.weekday,
      ...(options.excludeRuleId ? { id: { not: options.excludeRuleId } } : {}),
      group: teacherGroupFilter(teacherUserId),
    },
    include: { group: true },
  });
  for (const rule of rules) {
    if (options.excludeGroupId && rule.groupId === options.excludeGroupId) continue;
    if (
      dbDateKey(rule.startsOn) <= input.endsOn &&
      dbDateKey(rule.endsOn) >= input.startsOn &&
      minutesOverlap(rule.localStartMinutes, rule.durationMinutes, input.localStartMinutes, input.durationMinutes)
    ) {
      throw conflict("TEACHER_SCHEDULE_CONFLICT", `الموعد يتعارض مع مجموعة ${rule.group.name}`);
    }
  }

  const utcRangeStart = localDateTimeToUtc(input.startsOn, 0);
  const utcRangeEnd = localDateTimeToUtc(addDateDays(input.endsOn, 1), 0);
  const explicit = await prisma.scheduledSession.findMany({
    where: {
      ...(options.excludeSessionId ? { id: { not: options.excludeSessionId } } : {}),
      status: { in: ["SCHEDULED", "OPEN"] },
      scheduledStart: { lt: utcRangeEnd },
      scheduledEnd: { gt: utcRangeStart },
      group: teacherGroupFilter(teacherUserId),
    },
    include: { group: true },
  });
  for (const session of explicit) {
    for (const dateKey of datesTouched(session.scheduledStart, session.scheduledEnd)) {
      if (dateKey < input.startsOn || dateKey > input.endsOn || dateOnlyWeekday(dateKey) !== input.weekday) continue;
      const occurrenceStart = localDateTimeToUtc(dateKey, input.localStartMinutes);
      const occurrenceEnd = new Date(occurrenceStart.getTime() + input.durationMinutes * 60_000);
      if (instantOverlap(session.scheduledStart, session.scheduledEnd, occurrenceStart, occurrenceEnd)) {
        throw conflict("TEACHER_SCHEDULE_CONFLICT", `الموعد يتعارض مع ${session.group.name}`);
      }
    }
  }
}
