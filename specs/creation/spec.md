# Product specification: SQL Server Connection App

Status: Draft for implementation  
Date: 2026-12-12  
Design: [Software Design Document](./sdd.md)

## 1. Goal

Build a JavaScript desktop app with Electron and a dark appearance inspired by VS Code. A user enters SQL Server credentials, connects, saves the successful connection, and moves to an actions view.

This delivery defines requirements and design only. App implementation is a later task.

## 2. Scope and decisions

| Topic | Decision |
| --- | --- |
| App structure | One Electron window and one HTML page, with a connection view and an actions view. “Redirect” means switching views in the same window. |
| Connection form | Exactly three input fields and one Connect button. |
| Actions | Exactly two buttons: Read Schema and Compare Schema, following the user's clarification to use only the two named buttons. |
| Action behavior | Both buttons are disabled placeholders with no implementation. |
| Initial platform | Windows desktop; support for other operating systems is outside this iteration. |
| Authentication | SQL Server username/password authentication. |
| Database | Use the login's configured default database; do not add a database input. |
| Saved connections | Persist only the latest successful connection for the current OS user. |

Windows support, authentication, default database selection, and persistence details are design assumptions where the request did not specify behavior.

## 3. User flow

1. Open the app and see the connection form.
2. Enter Server Name, Username, and Password.
3. Select Connect or press Enter from the form.
4. See a Connecting... state while the app authenticates with SQL Server.
5. After authentication and local persistence both succeed, see the actions view.
6. See Read Schema and Compare Schema as disabled buttons with a short “Not implemented yet” explanation.

On a later launch, show the connection form with the saved server and username. Keep the password field empty and indicate when a saved password can be reused. Reconnect only when the user selects Connect; do not connect automatically.

## 4. Functional requirements

| ID | Requirement |
| --- | --- |
| FR-01 | Launch one desktop window containing one locally packaged HTML page. |
| FR-02 | Initially display exactly three labeled fields: Server Name, Username, and Password, plus one Connect button. The password input must mask entered characters. |
| FR-03 | Require a nonempty server, username, and usable password. Trim surrounding whitespace from server and username; preserve password characters exactly. Show inline validation before a network attempt. |
| FR-04 | Accept a hostname, IPv4 address, localhost, or a named instance such as SERVER\INSTANCE in Server Name. Use TCP port 1433 for a default instance. Custom ports and full connection strings are outside this iteration. |
| FR-05 | Connect to SQL Server using the supplied credentials and the login's default database. Successful authentication, rather than a simulated delay, determines success. |
| FR-06 | Permit only one attempt at a time. Disable the fields and Connect button while connecting and saving; restore them on failure. Set a 15-second database connection timeout. |
| FR-07 | Save server, username, and an OS-encrypted password locally only after a successful database connection. Replace the previous saved connection only when the new save succeeds. |
| FR-08 | Enter the actions view only after connection and persistence succeed. Keep the live connection in the main process for the app session. |
| FR-09 | Display exactly two disabled action buttons, Read Schema and Compare Schema. They must not send requests, run SQL, or navigate elsewhere. |
| FR-10 | On validation, authentication, network, certificate, timeout, or saving failure, stay on the connection view and show a useful message without secrets. Allow retry using the same Connect button. |
| FR-11 | Restore saved server and username on restart. A blank password may reuse the saved secret only when those values match the saved profile and the secret can be decrypted. An entered password takes precedence. Otherwise require a password. |
| FR-12 | Clear the entered password from the form after success. Never display a saved password, return it to the renderer, or write plaintext credentials to logs or browser storage. |
| FR-13 | If the live connection reports a fatal error, return to the connection view with an inline error and retain the saved profile. Release connection resources on failed attempts and app shutdown. |

## 5. Appearance and interaction

- Use a VS Code-inspired dark palette, compact spacing, Segoe UI or a system sans-serif font, and a blue primary button.
- Center a simple connection form; avoid sidebars, menus inside the page, extra inputs, and additional form buttons.
- Keep the same dark shell when switching to the actions view.
- Use visible labels, readable text, visible keyboard focus, and logical tab order: Server Name, Username, Password, Connect.
- Announce connection status and validation errors to assistive technology. Do not rely on color alone for errors.
- Keep the layout usable at an 800 x 600 window size and allow scrolling if display scaling requires it.

## 6. Persistence and security

- Store one profile under Electron's per-user application data directory. Do not save an active network connection object.
- Encrypt the password with OS-backed protection through Electron safeStorage. If secure storage is unavailable or saving fails, report failure and do not enter the actions view.
- A missing profile starts an empty form. An unreadable, corrupt, or undecryptable profile shows a recoverable message and permits entering fresh credentials.
- Require encrypted SQL transport and certificate validation by default. A server with an untrusted certificate must produce an actionable error; do not silently bypass validation. Connection troubleshooting update: allow an explicit **Trust server certificate (development)** checkbox, unchecked by default, saved only after success, and cleared when editing the server name. Support `.` and `(local)` aliases by normalizing them to localhost. The checkbox supplements the three connection text/password fields.
- SQL access, filesystem access, and credential encryption belong in the main process. Expose only narrowly defined operations to the renderer.

## 7. Acceptance criteria

| ID | Scenario and expected result | Requirements |
| --- | --- | --- |
| AC-01 | Fresh launch shows one window, a dark connection form, exactly three labeled inputs, and one Connect button. | FR-01, FR-02 |
| AC-02 | Missing required information shows inline errors and makes no connection request. Password whitespace is preserved. | FR-03 |
| AC-03 | Valid credentials for a reachable SQL Server connect to the login's default database, save the profile, then show the actions view. | FR-04, FR-05, FR-07, FR-08 |
| AC-04 | Repeated clicks or Enter presses during an attempt create no parallel attempts. The form remains responsive and a connection timeout permits retry. | FR-06 |
| AC-05 | Incorrect credentials, an unavailable server, or an invalid certificate keep the connection form visible with a useful error. The previous saved profile remains unchanged. | FR-07, FR-10 |
| AC-06 | A secure-storage or disk-write failure after authentication closes the candidate connection, preserves the previous profile, and prevents navigation. | FR-07, FR-08, FR-10 |
| AC-07 | The actions view has only Read Schema and Compare Schema buttons. Both are disabled; no schema reading, comparison, or related SQL is implemented. | FR-09 |
| AC-08 | After restarting, server and username are restored. Selecting Connect can reuse the saved password for the matching profile; editing either identity field requires a password unless restored to the matching values. | FR-11 |
| AC-09 | Corrupt or undecryptable saved data does not crash the app or expose secrets; entering fresh credentials remains possible. | FR-10, FR-11 |
| AC-10 | The saved file contains no plaintext password. Logs, renderer responses, and browser storage contain no saved secret; the entered password is cleared after success. | FR-12 |
| AC-11 | A fatal session error returns to the form. Failed attempts and app exit leave no app-owned connection resources running. | FR-13 |
| AC-12 | The form is usable by keyboard, has visible focus and labels, announces errors/status, and fits or scrolls at the minimum window size. | Section 5 |

## 8. Out of scope

- Reading schemas, comparing schemas, migration generation, or database modification.
- A third action button, query editor, database picker, or multiple saved profiles.
- Windows integrated authentication, domain authentication, or cloud identity flows.
- Theme switching, automatic reconnect, background health polling, installers, and automatic updates.
