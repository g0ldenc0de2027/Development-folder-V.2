# Specification: Order Intake API

### FR-201 — Valid Order Creation
- **Priority:** Must
- **Description:** When a client submits POST /orders, the service MUST validate required SKU items, persist the order transactionally, and return HTTP 201 within 200 ms.
- **Acceptance:** Given valid SKUs, When POST /orders runs, Then status is 201 and orderId is returned.
- **Owner:** backend-lead
- **Source:** api-brief#2

### FR-202 — Invalid Order Rejection
- **Priority:** Must
- **Description:** If the SKU payload is empty, the service MUST reject the request with HTTP 400 and RFC 9457 ProblemDetails.
- **Acceptance:** Given empty SKUs, When POST /orders runs, Then status is 400 application/problem+json.
- **Owner:** backend-lead
- **Source:** api-brief#3

### NFR-201 — Deterministic Timeout Guard
- **Priority:** Must
- **Description:** When downstream inventory fails to respond, the service SHALL NOT silently drop SKU lines and MUST return HTTP 503 after 30 s.
- **Acceptance:** Timeout test triggers HTTP 503 after 30 s.
- **Owner:** sre-lead
- **Source:** reliability-policy
- **Evidence:** N/A (reason: golden standard baseline fixture)

## Assumptions

- **ASM-001:** Downstream inventory lock holds for 30 seconds (`verify_by: 2026-12-31`).
