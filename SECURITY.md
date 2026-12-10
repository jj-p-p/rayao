# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the repository's **Security** tab
and choose **Report a vulnerability**. Do not open a public issue for a security problem.

Include what you found, how to reproduce it and what an attacker could do with it. You will get
an answer as soon as possible; fixes are released as a new version with the advisory.

## Scope

Reports are especially welcome about:

- `.wsz` skins, Milkdrop presets, FLAC/CUE files or CD metadata that crash the app, escape their
  folder or reach code execution through the webview or its commands;
- forged answers from AccurateRip, CUETools DB, MusicBrainz, the skin museum or the lyrics
  providers being presented as trustworthy;
- anything that could overwrite or delete a user's files outside what they asked for.

CUETools DB only answers over plain HTTP, so its results are shown as unauthenticated and are
never reported as verified on their own; AccurateRip is fetched over HTTPS.

## Verifying a download

Every release lists the SHA-256 of its installer and carries a GitHub build provenance
attestation:

```
gh attestation verify Rayao_<version>_x64-setup.exe --repo jj-p-p/rayao
```
