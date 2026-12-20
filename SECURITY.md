# Security and privacy

## Local data

The plugin creates a dedicated browser profile and a small state file under its `dataDir` (see the README). The browser profile can contain login cookies and local storage for elang.zju.edu.cn. Treat the whole data directory as private:

- Do not commit `profile/`, `state.json`, `captcha.png`, or `tmp/`.
- Do not attach a copied browser profile or captcha image to a public issue.
- Do not share one `dataDir` between different people who use the same operating-system account. Set a separate `dataDir` for each person instead.

The plugin does not include any account credentials, cookies, tokens, answer keys, or captured personal results. Its reply payload does not include the account name or raw result-page text. `state.json` stores the selected topic and a small structured summary of the most recent submitted result.

## Reporting a vulnerability

Please report security or privacy vulnerabilities privately through the repository's GitHub **Security advisories** feature (Report a vulnerability) after the repository is published. Do not open a public issue containing credentials or personal data. Include the plugin version, a concise reproduction, and the potential impact. Remove any tokens, cookies, passwords, verification codes, or personal account details from logs before sharing them.
