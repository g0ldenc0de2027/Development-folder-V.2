# Feature: Lite Internal Build Filter

### FR-101 — In-Memory Build Filter
- **Priority:** Must
- **Description:** When the operator selects a status chip, the utility SHALL filter visible build rows in memory within 50 ms.
- **Acceptance:** Given a local build list, When status chip is clicked, Then matching rows display within 50 ms.
- **Owner:** owner
- **Source:** internal-utility-brief
- **Evidence:** N/A (reason: initial golden baseline fixture, tracked in trace-check)

### NFR-101 — Offline UTF-8 Export
- **Priority:** Should
- **Description:** The utility SHOULD export filtered rows as UTF-8 CSV without network egress.
- **Acceptance:** Output bytes contain no BOM and zero external calls occur.
- **Owner:** owner
- **Source:** nfr-checklist
