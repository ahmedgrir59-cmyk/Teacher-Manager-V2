# Teacher Manager V2

**Status: Work in progress / active development** · Windows-first desktop application

Teacher Manager V2 is a local-first education management system for teachers and learning centers. It combines daily classroom operations, student records, financial workflows and administrative controls in an Arabic interface.

## Interface preview

![Teacher Manager dashboard design preview](docs/images/dashboard-preview.png)

*Illustrative reconstruction of the dashboard based on the existing interface source, with fictional example data. Not a runtime screenshot.*

## Project capabilities

- Student profiles, groups, schedules and attendance.
- Assessments, grades, student cards and reporting.
- Fees, collections, payment reversals and shift accountability.
- Staff roles, permissions and place-scoped operations.
- Guardian communication workflows and a durable local messaging outbox.
- Desktop backup and recovery, device licensing and signed-update architecture.

## Architecture

| Component | Technology |
| --- | --- |
| User interface | React, TypeScript, Vite |
| Desktop shell | Electron |
| Local API | Node.js, Express |
| Persistence | Prisma, SQLite |
| Shared business rules | TypeScript workspace packages |
| Native verification | Rust |
| Control service | Separate Node.js / Express service |

The desktop application uses a loopback API and a local database. The separate control service handles licensing, update coordination and messaging relay workflows. Production credentials, databases, signing keys and runtime trust configuration are not distributed in this repository.

## Repository structure

```text
apps/api/              Local API and database migrations
apps/web/              Arabic React interface
apps/desktop/          Electron desktop integration
apps/control-service/  Control service
packages/              Shared contracts and business logic
native/security-core/  Native security component
tools/                 Development and verification tooling
release/               Release configuration and templates
```

## Development

Requires Node.js 22 or newer (use a version compatible with the locked dependencies), npm and Rust/Cargo for native verification. Windows is the primary target.

```sh
npm ci
npm run db:generate:all
npm run typecheck
npm test
npm run test:rust
npm run build
```

The application requires its normal local database initialization and appropriate development trust/licensing configuration. The example trust configuration is not a production configuration. See the package scripts and release template for further details. No production installation or live control service is supplied.

## Current status

This is a development snapshot, not a production release. Core workflows are implemented; ongoing work includes usability refinements, regression testing, packaged Windows acceptance and deployment validation. The public snapshot has not been independently built or runtime-tested as a whole. No real student or customer data is included intentionally.

## Rights

Source is published for project review. No open-source license is granted by this README.
