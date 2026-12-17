---
title: Security issues and code of conduct
description: How to report a security vulnerability privately, which versions are supported, what to put in a report, and the code of conduct for taking part in the project
sidebar_position: 5
---

## Reporting a security vulnerability {#security}

AutoBOM handles company BOM and material data and may be reachable from the public internet. If you find a problem that could lead to **unauthorized access, data leakage, remote code execution or denial of service**, please tell us **privately** instead of opening a public issue or PR.

### How to report {#how}

Choose one of the following:

1. **GitHub private vulnerability reporting** (recommended): **Security → Report a vulnerability** on the repository page. Only maintainers can see it, and it lets us coordinate the timing of the fix and its disclosure.
2. If that entry point is not enabled: open an issue that **does not contain any vulnerability details**, saying that you found a security issue and would like to discuss it privately. A maintainer will reply with a way to contact them.

### What to put in the report {#what}

- The affected version or commit (the version number at the bottom left of the sidebar)
- The type of problem and its impact (what can be done, what data can be obtained)
- Steps to reproduce, ideally with a minimal example request
- What you think the cause might be (optional)
- Whether it has already been disclosed publicly

**Please do not** attach real customer BOMs or material data to the report.

### How we handle reports {#process}

| Stage | Target time |
| --- | --- |
| Confirm receipt | Within 3 working days |
| Assess the impact and decide on a fix | Within 10 working days |
| Fix and release | Depends on severity; high-severity issues are scheduled first |
| Public acknowledgement | After the fix is released, with your consent |

This is an open-source project maintained by an individual and a team in their spare time. The times above are targets, not commitments.

### Scope {#scope}

The following are not security vulnerabilities. Please use a regular [issue](/contribute/github-flow#issues) for them:

- Problems that require administrator rights to trigger
- Deployments where the public default password was not changed
- Leaked secrets in `.env` (rotate the secrets)
- Social engineering, or attacks against third-party services

### The project's own security design {#design}

To learn how permissions and auditing are designed, read [Permissions, access control and auditing](/dev/access-control) in the developer documentation. One convention there matters most: queries that are scoped by data range in server code must explicitly turn off `overrideAccess`. If you contribute code, please follow it.

## Supported versions {#supported}

Security fixes are provided for the **latest minor version** only. If you find a problem in an older version, upgrade to the latest one before reporting it.

## Code of conduct {#code-of-conduct}

### Our pledge {#pledge}

As members, contributors and maintainers, we pledge to make participation in our project a harassment-free experience for everyone, regardless of age, body size, visible or invisible disability, ethnicity, sex characteristics, gender identity and expression, level of experience, education, socio-economic status, nationality, personal appearance, race, religion or sexual identity and orientation.

### Our standards {#standards}

Examples of behaviour that contributes to a positive environment:

- Demonstrating empathy and kindness toward other people
- Being respectful of differing opinions, viewpoints and experiences
- Giving and gracefully accepting constructive feedback
- Accepting responsibility and apologizing to those affected by our mistakes, and learning from the experience
- Focusing on what is best not just for us as individuals, but for the overall community

Examples of unacceptable behaviour:

- The use of sexualized language or imagery, and sexual attention or advances of any kind
- Trolling, insulting or derogatory comments, and personal or political attacks
- Public or private harassment
- Publishing other people's private information without their explicit permission
- Other conduct which could reasonably be considered inappropriate in a professional setting

### Enforcement responsibilities {#enforcement}

Maintainers are responsible for clarifying and enforcing our standards of acceptable behaviour and will take appropriate and fair corrective action in response to any behaviour that they deem inappropriate, threatening, offensive or harmful, including removing, editing or rejecting comments, commits, code, issues and other contributions that are not aligned to this code of conduct.

### Scope {#scope-coc}

This code of conduct applies within all project spaces, and also applies when an individual is representing the project in public spaces.

### Enforcement {#enforcement-guidelines}

Community managers will follow these community impact guidelines in determining the consequences for any action they deem in violation of this code of conduct:

| Impact | Consequence |
| --- | --- |
| Use of inappropriate language or other behaviour deemed unprofessional or unwelcome | A private, written warning from community managers, with clarity about the nature of the violation and an explanation of why the behaviour was inappropriate |
| A single incident or series of actions | A warning with consequences for continued behaviour, including temporary exclusion from interaction with the people involved |
| A severe violation or a sustained pattern of violations | A temporary or permanent ban from interaction or participation in project spaces |

### Attribution {#attribution}

This code of conduct is adapted from the [Contributor Covenant](https://www.contributor-covenant.org/), [version 2.1](https://www.contributor-covenant.org/version/2/1/code_of_conduct.html).
