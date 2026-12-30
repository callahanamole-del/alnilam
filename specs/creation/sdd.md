# Software Design Document: SQL Server Connection App

Status: Draft for implementation  
Date: 2026-12-12  
Requirements: [Product specification](./spec.md)

## 1. Design summary

Use Electron with plain JavaScript, HTML, and CSS. Render two views inside one HTML page and one BrowserWindow. Keep database access and profile persistence in one main-process connection module so the renderer only requests a connection and receives a safe result.

The actions view contains exactly two disabled placeholders: Read Schema and Compare Schema. This design includes no schema functionality.

## 2. Technology decisions

| Area | Choice and reason |
| --- | --- |
| Desktop runtime | Electron for a JavaScript desktop app. Pin a supported runtime and dependency versions during implementation. |
| Renderer | Plain JavaScript, HTML, and CSS; two simple views do not require a UI framework or routing library. |
| SQL driver | mssql with its default Tedious driver, keeping SQL authentication in JavaScript without a native ODBC dependency. See the [driver documentation](https://github.com/tediousjs/node-mssql). |
| Persistence | One versioned JSON profile in app.getPath('userData'), with an OS-encrypted password. |
| Secret protection | Electron safeStorage in the main process; choose the supported secure interface for the pinned runtime and fail if encryption is unavailable. See [safeStorage documentation](https://www.electronjs.org/docs/latest/api/safe-storage). |
| Appearance | Local CSS tokens for a VS Code-inspired dark palette; no external assets required. |

## 3. Modules and process layout

```mermaid
flowchart LR
    R[Renderer: form and actions views] --> P[Preload: narrow connection interface]
    P --> M[Main: connection module]
    M --> D[(SQL Server)]
    M --> S[Profile persistence and OS encryption]
```

| Module | Responsibility |
| --- | --- |
| Main bootstrap | Create one window, register IPC handlers, initialize the connection module, and coordinate shutdown. |
| Connection module | Validate requests, resolve entered or saved credentials, connect, save atomically, own the active pool, and translate failures. |
| Preload bridge | Expose named operations through contextBridge; never expose raw ipcRenderer or arbitrary channel invocation. |
| Renderer | Render the form and actions, validate for immediate feedback, manage loading state, and show safe messages. |

Keep SQL configuration and persistence details private to the connection module. Its internal driver and storage seams accept production adapters and controlled test adapters, allowing failure scenarios to be checked through the same interface used by callers.

Proposed implementation layout, not files created by this documentation task:

```text
src/
  main/
    main.js
    connection.js
    profile-store.js
  preload/
    preload.js
  renderer/
    index.html
    app.js
    styles.css
spec/
  spec.md
  sdd.md
```

## 4. Renderer-facing interface

Expose window.connection with the following operations. The notation below describes JavaScript values, not a TypeScript requirement.

| Operation | Input | Result |
| --- | --- | --- |
| loadSavedProfile() | None | { profile: null or { serverName, username, hasSavedPassword }, warning: null or safe message } |
| connect(request) | { serverName: string, username: string, password: string } | { ok: true, connection: { serverName, username } } or { ok: false, code, message } |
| onConnectionLost(listener) | Callback receiving { code, message } | An unsubscribe function; only forwards sanitized main-process connection-loss events. |

- Invoke handlers only from the app's own top-level renderer. Validate sender, payload types, server syntax, and required fields in the main process.
- Treat a nonempty password as newly entered credentials. For an empty password, load the saved secret only if normalized server and username exactly match the saved profile.
- The renderer's hasSavedPassword flag is informational; the main process independently verifies identity matching and decryptability on every request.
- Trim server and username only. Do not trim, normalize, or log passwords. Treat an all-whitespace password as nonempty.
- Return validation failure when neither an entered password nor a usable matching saved password exists.
- Reject duplicate in-flight requests with BUSY even if the renderer fails to disable submission.
- Never return encrypted or decrypted saved secrets, raw SQL errors, full driver configuration, or filesystem paths.
- No schema-related operations or IPC handlers are defined.

## 5. Connection lifecycle

```mermaid
stateDiagram-v2
    [*] --> Form
    Form --> Connecting: Valid Connect request
    Connecting --> Saving: Authentication succeeds
    Connecting --> Form: Validation or connection failure
    Saving --> Actions: Atomic save succeeds
    Saving --> Form: Encryption or write failure; close candidate
    Actions --> Form: Fatal connection error
```

1. Show the form. Load saved public metadata, if available, without connecting.
2. On submission, disable the form, clear the prior inline error, and request a connection through preload.
3. In the main process, acquire the single-attempt guard, validate values, and resolve the password.
4. Create a dedicated mssql ConnectionPool and attach an error listener before connecting.
5. Build a configuration object rather than interpolating a connection string. Pass user and password as separate values; omit database to use the server-configured login default.
6. For a default instance, use server and port 1433. For SERVER\INSTANCE, use the driver's documented named-instance configuration and omit an explicit port. Named-instance resolution requires SQL Server Browser and reachable UDP 1434. These behaviors follow the [driver configuration documentation](https://github.com/tediousjs/node-mssql#configuration).
7. Set connectionTimeout to 15000, options.encrypt to true, and options.trustServerCertificate to false. Configure a small pool with maximum 1. Do not add a certificate-bypass control to the form.
8. Await successful authentication. Opening the pool is the connectivity check; do not query application tables or schema metadata.
9. Encrypt and atomically persist the successful profile. If encryption, writing, or the candidate pool fails before commit, close the candidate and return failure without replacing the previous profile.
10. Promote the candidate to the active session and return success only after persistence commits. Switch views and clear the renderer's entered password.
11. On failure, release the attempt guard and restore the form. On success, release the guard while retaining the main-process pool.
12. Route later fatal pool errors to the connection-loss event, close the pool, and return to the form. Keep the saved profile so Connect can retry. A saved profile is configuration, not proof of a currently live session.
13. On window closure or app quit, reject new attempts, prevent pending work from updating a destroyed renderer, and close candidate and active pools with a bounded shutdown wait.

A failed save must not cause a successful navigation. Never leave an unsuccessful candidate as the active session. Mark a candidate failed if its error listener fires before promotion; if failure occurs after commit, handle it as connection loss and retain the last successfully saved profile.

## 6. Profile persistence

Store the profile in connection.json under the per-user app data directory. Persist only this shape:

```json
{
  "version": 1,
  "serverName": "sql.example.internal",
  "username": "app_user",
  "encryptedPassword": "<base64-encoded OS-encrypted bytes>"
}
```

- Encrypt through safeStorage after Electron is ready. Base64 encodes ciphertext for JSON; it is not the encryption method.
- Write a temporary file in the same directory, flush and close it, then replace the target atomically. Clean up abandoned temporary files without treating them as profiles. Keep the old target on replacement failure.
- Validate version and required value types before using a loaded file. Missing files mean no saved profile; malformed files, unsupported versions, or failed decryption produce a recoverable warning.
- Return metadata and whether the secret is usable, never the secret itself. Decrypt only in the main process and avoid retaining extra plaintext copies.
- A fresh successful connection may replace an unreadable profile. Do not overwrite or delete a profile on a failed connection attempt.
- Encryption follows the OS user's protection model; it does not protect against every process running as that same user. The [safeStorage platform notes](https://www.electronjs.org/docs/latest/api/safe-storage#platform-specific-key-providers) describe those limits.

## 7. UI design

| Token | Suggested value |
| --- | --- |
| Window background | #1E1E1E |
| Form surface | #252526 |
| Input background | #3C3C3C |
| Primary text | #D4D4D4 |
| Secondary text | #A6A6A6 |
| Primary button and focus accent | #007ACC |
| Error text | #F48771 |

Use a vertically stacked form with a maximum width around 400px, persistent labels, and one full-width Connect button. During work, show Connecting... followed by Saving... without adding buttons. Put inline status in an aria-live region; associate field errors with their inputs.

Use text input for Server Name and Username, and input type=password for Password. When a matching saved secret is available, show a text hint that leaving Password empty reuses it. Hide that hint if the identity changes. Never fill the field with a fake password value.

The actions view replaces the form and shows a connection summary containing server and username, followed by two native disabled buttons labeled Read Schema and Compare Schema. Include a short explanation that these actions are not implemented. Do not attach click handlers.

## 8. Failure handling

| Code | User-facing behavior |
| --- | --- |
| VALIDATION_ERROR | Identify missing or invalid values; keep the form editable. |
| AUTH_FAILED | Explain that the server rejected the credentials. |
| CONNECTION_FAILED | Explain that the server or named instance could not be reached. |
| CONNECTION_TIMEOUT | Explain that the attempt timed out and allow retry. |
| CERTIFICATE_ERROR | Explain that a trusted server certificate is required. |
| STORAGE_UNAVAILABLE | Explain that secure credential storage is unavailable. |
| SAVE_FAILED | Explain that the connection could not be saved; close the candidate. |
| BUSY | Keep the current pending state; do not start a second attempt. |
| CONNECTION_LOST | Return to the form with a connection-lost message. |
| UNEXPECTED_ERROR | Show a generic retryable message; record only a sanitized category. |

Map driver error categories in the main process. Do not echo raw exception strings because they may include credentials or internal configuration. Preserve entered values on retryable failures, then clear the entered password after a successful connection or window destruction.

## 9. Electron configuration

Create the window with nodeIntegration disabled, contextIsolation enabled, sandbox enabled, and a narrowly scoped preload bridge. Load only packaged app content, apply a restrictive Content Security Policy, and deny unexpected navigation and new windows. These choices follow [Electron's security guidance](https://www.electronjs.org/docs/latest/tutorial/security).

Keep credentials out of URLs, localStorage, sessionStorage, console output, and persisted diagnostic data. Use the driver configuration object to avoid connection-string parsing issues with password punctuation.

## 10. Verification plan

During implementation, verify behavior through the connection module's interface using controlled SQL and storage adapters: validation, saved-secret matching, duplicate requests, successful ordering, encryption/write failures, preservation of the old profile, pool error cleanup, and secret-free results.

Run an integration check against a real test SQL Server with SQL authentication, a valid certificate, and a usable default database. Cover valid credentials, rejected credentials, an unreachable endpoint, a named instance where available, and certificate rejection. Never use a production database for these checks.

Perform a desktop smoke check against AC-01 through AC-12 in the product specification, including restart persistence, keyboard access, exact control counts, and disabled actions. No app code or tests are implemented as part of these documents.
