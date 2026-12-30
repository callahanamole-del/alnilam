# AmTools SQL Server

An Electron app with TypeScript renderer and preload scripts, JavaScript main-process code, and a VS Code-inspired dark connection form. Read Schema shows visible tables and columns in collapsible cards, with expandable sections for indexes, foreign keys, and checks. Save schema exports all of this metadata to JSON under each table. Compare Schema opens a saved JSON file and compares it against a fresh read of the selected database.

Comparison shows added, removed, and changed tables, columns, indexes, foreign keys, and checks, with saved and current values side by side. Tables match by schema and name; columns, indexes, and constraints match by name. Database-specific IDs are ignored. Comparison includes column order, index key order and included columns, filters and uniqueness, foreign key mappings and referential actions, check definitions, and disabled/trust/replication flags. Older files without the new collections still open; missing collections are treated as empty and current objects appear as additions. Stored procedures are not included.

## Run

Install Node.js 24 LTS, then run in this directory:

```powershell
npm install
npm start
```

`npm start` builds the app before launching it. Run `npm run typecheck` to check TypeScript without emitting files, or `npm run build` to compile into `dist/` and copy HTML/CSS assets. Generated files are ignored by Git. TypeScript uses strict checking and source maps; `allowJs` lets existing JavaScript modules build alongside TypeScript as they are migrated. See the [TypeScript configuration reference](https://www.typescriptlang.org/tsconfig/) for compiler options.

Run automated checks with `npm test`, the Electron launch check with `npm run test:desktop`, and page navigation checks with `npm run test:navigation`. Each test command builds first and exercises the compiled app. Navigation checks use a simulated SQL pool and an isolated temporary profile.

After connecting and saving successfully, the same window loads `actions-view.html`. The SQL connection stays active in the main process. Reloading Actions View keeps the session; connection loss returns to the connection form with a message.

Shared renderer helpers live in `src/renderer/framework.ts`. Every page loads the compiled `framework.js` with `defer` before its page script. Use `$` for typed element lookup and `setStatus(message, error)` for pages with a `status` element. Element types live in `src/renderer/globals.d.ts`; the shared preload API contract lives in `src/shared/connection-api.ts`. Add reusable helpers here once; keep page-specific behavior in the page scripts. Edit files under `src/` and rebuild to see changes.

## Debug in VS Code

Open this `app` directory in VS Code and run `npm install` if dependencies are missing. Debug configurations are in `.vscode/launch.json` (`.vs` is used by Visual Studio).

1. Close any running copy of AmTools before debugging; the app allows only one instance.
2. Set a breakpoint by clicking beside a line number.
3. Open **Run and Debug** (`Ctrl+Shift+D`), select a configuration, and press **F5**:
   - **Electron: Main** builds and launches the app, with source maps for `src/main/main.js`, `connection.js`, and `profile-store.js`.
   - **Electron: Main + Renderer** also attaches to UI code in `src/renderer/app.ts`. Reload the app with `Ctrl+R` after attachment to hit UI startup breakpoints.
   - **Electron: Renderer** attaches to an app already launched with **Electron: Main**.
   - **Tests: Unit** runs the unit tests under the debugger.

Use **F10** to step over, **F11** to step into, **F5** to continue, and **Shift+F5** to stop. Inspect variables in the Variables panel, Watch panel, or Debug Console. The renderer debugger uses local port 9222; close other debug sessions using that port first.

Enter a hostname, IPv4 address, localhost, `.`, `(local)`, or `SERVER\INSTANCE`, plus a SQL Server username and password. Local aliases are normalized to localhost, including `.\INSTANCE`. Default instances use port 1433. Custom ports and full connection strings are not supported. Named instances require SQL Server Browser and UDP 1434 access. SQL Server must allow TCP/IP, SQL authentication, and access to the login's default database.

Certificate validation is enabled by default. For a known development server with a self-signed certificate, select **Trust server certificate (development)**. This skips certificate identity validation while keeping encryption enabled. The selection is saved after a successful connection and cleared when you edit the server name.

To run a real connection check, set `AMTOOLS_SQL_PASSWORD` in your environment and run `npm run test:connection`. It defaults to server `.` and user `sa`; override these with `AMTOOLS_SQL_SERVER` and `AMTOOLS_SQL_USER`. Set `AMTOOLS_SQL_TRUST_CERTIFICATE=true` only when intentionally trusting your development server. The check drives the actual Connect form, verifies the actions view, and saves the successful profile using OS-encrypted storage. It never prints the password.

The latest successful connection is saved in `connection.json` in Electron's per-user application data folder. The password is encrypted using Windows OS-backed storage. On restart, leave Password empty to reuse it when server and username match. No connection is attempted until Connect is selected.

Requirements: [connection spec](specs/creation/spec.md) · [original design](specs/creation/sdd.md) · [Actions View spec](spec/actions-view/spec.md).
