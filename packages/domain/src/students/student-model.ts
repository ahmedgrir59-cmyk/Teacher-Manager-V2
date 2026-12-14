import { computeStudentServiceState, type StudentServiceState } from "../licensing/session-lease.js";

export const normalizeArabicSearch = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase("ar");
export const normalizePhone = (value: string) => value.replace(/[\s()-]/g, "");

export function nextStudentServiceState(input: {
  activationOrdinal: number;
  paidStudentSlots: number;
  graceStudentSlots: number;
}): StudentServiceState {
  return computeStudentServiceState(input.activationOrdinal, input.paidStudentSlots, input.graceStudentSlots);
}

export function studentOperationalServicesEnabled(serviceStatus: StudentServiceState): boolean {
  return serviceStatus === "ACTIVE" || serviceStatus === "GRACE";
}
