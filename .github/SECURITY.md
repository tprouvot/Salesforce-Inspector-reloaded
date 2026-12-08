# Security Policy

## Supported Versions

Only the latest release published on the Chrome Web Store / Edge / Firefox Add-ons
receives security fixes.

| Version | Supported |
| ------- | --------- |
| Latest  | ✅        |
| Older   | ❌        |

## Reporting a Vulnerability

Please do **not** open a public issue for security problems.

Use GitHub's private reporting:
**Security tab → "Report a vulnerability"**
(<https://github.com/tprouvot/Salesforce-Inspector-reloaded/security/advisories/new>)

Include: affected version and browser, steps to reproduce, impact, and a
proof of concept if you have one. Never include real customer data or live
session tokens.

## What to expect

This is a volunteer-maintained open-source project. We'll review reports as
time allows, keep you updated on progress, and credit you in the release
notes and advisory unless you prefer to stay anonymous.

## Scope

In scope:

- Leaking or mishandling Salesforce session IDs / access tokens
- XSS or code injection in extension pages (data export/import, REST explorer, etc.)
- Unsafe message passing between content script, background and pages
- Excessive permissions or unexpected network calls
- Vulnerable or tampered dependencies

Out of scope:

- Issues needing an already-compromised browser or machine
- Actions a logged-in user is already permitted to do in Salesforce
- Salesforce platform vulnerabilities (report those via <https://trust.salesforce.com/en/security/security-response/>)
- Findings with no demonstrable security impact

## Disclosure

We follow coordinated disclosure: please give us reasonable time to ship a
fix before making the issue public.
