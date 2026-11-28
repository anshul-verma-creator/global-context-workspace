# Global Context Workspace — Production Deployment Guide

> **Status note (2026-11-12).** This guide was written ahead of the code. Statements marked "Planned, not implemented" describe behaviour that no code in this repository provides; see `docs/BUILD_STATUS.md` for the evidence and the `LE-xx` ids (`docs/superpowers/plans/2026-11-12-loose-ends-roadmap.md`). Nothing in this guide has been followed end to end on a clean machine yet.

## Overview

The Global Context Workspace is a local-first, multi-agent coordination and context synthesis platform. This guide covers deploying the server cluster, configuring production databases (PostgreSQL with `pgvector` and Redis 7), establishing high availability, running automated migrations, setting up health and readiness probes, and performing backup and disaster recovery.

---

## Architecture Topology

```
                  +-----------------------------------+
                  |  Load Balancer (Nginx / Cloud LB) |
                  |         (TLS Termination)         |
                  +-----------------+-----------------+
                                    |
                    +---------------+---------------+
                    |                               |
       +------------v------------+     +------------v------------+
       | Context Server Node 1   |     | Context Server Node 2   |
       | (Fastify + WS + Leases) |     | (Fastify + WS + Leases) |
       +------------+------------+     +------------+------------+
                    |                               |
                    +---------------+---------------+
                                    |
          +-------------------------+-------------------------+
          |                                                   |
+---------v-------------------+             +-----------------v---------+
| PostgreSQL 16 + pgvector    |             | Redis 7 (AOF + RDB)       |
| (Events, Objects, Relations)|             | (Event Streams, Leases)   |
+-----------------------------+             +---------------------------+
```

---

## 1. Quickstart: Docker Compose Deployment

The simplest and recommended deployment for single-node environments is using Docker Compose.

### Step 1: Clone and Configure Environment

```bash
git clone https://github.com/your-org/global-context-workspace.git
cd global-context-workspace/context-workspace

cp .env.production.example .env.production
# Edit .env.production and set strong secrets
```

### Step 2: Launch Stack

```bash
docker compose up -d --build
```

### Step 3: Verify Services

```bash
# Check container status
docker compose ps

# Check Server Health
curl http://localhost:3000/health
# Response: {"status":"ok","timestamp":1726938000000}

# Check Server Readiness (verifies Postgres & Redis connection)
curl http://localhost:3000/ready
# Response: {"status":"ready","timestamp":1726938000000}
```

---

## 2. Infrastructure Requirements

### Minimum Resource Allocations
- **Context Server**: 1 vCPU, 1 GB RAM
- **PostgreSQL 16**: 2 vCPU, 4 GB RAM (with SSD for WAL)
- **Redis 7**: 1 vCPU, 2 GB RAM

### Recommended Production Sizing
- **Context Server**: 2+ replicas, 2 vCPU, 2 GB RAM per replica
- **PostgreSQL 16**: 4 vCPU, 16 GB RAM (High IOPS SSD)
- **Redis 7**: 2 vCPU, 8 GB RAM (AOF enabled on NVMe SSD)

---

## 3. Database Configuration

### PostgreSQL with pgvector

Ensure the `pgvector` extension is installed and available:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
```

#### Production PostgreSQL Settings (`postgresql.conf`)
```ini
max_connections = 200
shared_buffers = 4GB
effective_cache_size = 12GB
work_mem = 64MB
maintenance_work_mem = 512MB
wal_level = replica
max_wal_size = 16GB
min_wal_size = 1GB
checkpoint_completion_target = 0.9
```

### Automatic Migrations

Migrations execute automatically upon server startup:
- Initial schema: schema_migrations
- Relational schema: repositories, capsules, sessions, events, context_objects, relations
- Vector schema: HNSW index over embeddings (`vector(1536)`) — **Planned, not implemented.** The server migrations (`apps/server/src/db/migrations.ts`) create no vector column or index and no code runs a vector query (LE-73). The `pgvector/pgvector:pg16` image in `docker-compose.yml` makes the extension available, but nothing uses it.
- Inverted index: PostgreSQL Full-Text Search (tsvector)

---

## 4. Redis Configuration

Redis handles live ephemeral state and event broadcast streams (`XADD`). The original text also said Redis handles agent lease management; leases are stored in PostgreSQL (`apps/server/src/leases/lease-engine.ts`), not Redis, so that part is **Planned, not implemented.**

#### Recommended `redis.conf`
```ini
# Persistence: AOF every second + RDB snapshots
appendonly yes
appendfsync everysec
auto-aof-rewrite-percentage 100
auto-aof-rewrite-min-size 64mb

# Memory management
maxmemory 4gb
maxmemory-policy noeviction

# Security
requirepass your_strong_redis_password
protected-mode yes
```

---

## 5. Kubernetes & Container Orchestration

### Health & Readiness Probes

Configure Kubernetes probes to target the server endpoints:

```yaml
livenessProbe:
  httpGet:
    path: /health
    port: 3000
  initialDelaySeconds: 10
  periodSeconds: 15
  timeoutSeconds: 3
  failureThreshold: 3

readinessProbe:
  httpGet:
    path: /ready
    port: 3000
  initialDelaySeconds: 5
  periodSeconds: 10
  timeoutSeconds: 5
  failureThreshold: 2
```

- `/health`: Liveness probe — checks if the Node.js event loop and Fastify HTTP listener are active.
- `/ready`: Readiness probe — performs live SQL query (`SELECT 1`) and Redis `PING`. Returns HTTP 503 if infrastructure dependencies are unavailable.

---

## 6. Backup & Disaster Recovery

### Automated Backups

Run the automated backup script daily via cron (the backup and restore scripts have never been run in an automated test, and `scripts/backup.sh` contains a default password, LE-76):

```bash
0 2 * * * /app/scripts/backup.sh >> /var/log/context_backup.log 2>&1
```

The script performs:
1. `pg_dump` with custom binary format of all events, objects, and relations.
2. Compression of raw chunks and SQLite snapshots.
3. Checksum generation (`SHA256SUMS`) for integrity verification.

### Disaster Recovery / Restore

To restore from a backup:

```bash
/app/scripts/restore.sh /backups/backup_20260921_020000
```

---

## 7. Security Best Practices

1. **TLS / HTTPS**: Always terminate TLS using a reverse proxy (e.g. Nginx, Traefik, AWS ALB) in front of the Context Server.
2. **Secret Filtering**: The server and agent run `@context-workspace/security` to scan for and redact credentials (AWS, OpenAI, Slack tokens, private keys) before persistence. — Partly implemented: the server's event route filters events (`apps/server/src/routes/events.ts`). **Planned, not implemented.** for the agent side: context objects written through MCP tools skip the filter (LE-08).
3. **Repository Isolation**: Multi-tenant or cross-team environments must use repository-scoped tokens (`allowedRepositories`). Tokens targeting unauthorized repositories are rejected with HTTP 403. — **Planned, not implemented.** `AuthorizationEngine` exists in `packages/security/src/auth.ts` and is tested as a library, but no server route calls it, so no route returns 403 for a repository mismatch and the server accepts any `repositoryId` it is sent (LE-60, LE-61).
4. **Device Revocation**: Stolen or compromised laptops/nodes can be immediately revoked via `DeviceRegistry.revokeDevice()`, which instantly invalidates all associated tokens. — **Planned, not implemented.** `DeviceRegistry` is an in-memory `Map` used by no server or MCP process, so a revocation would not survive a restart (LE-61).

---

## 8. Observability & Logging

1. **Structured JSON Logs**: All logs follow standard structured JSON with `timestamp`, `level`, `component`, and contextual metadata.
2. **Prometheus Metrics**: Integrated `MetricsRegistry` captures throughput, query latencies, cache hit rates, and lease contentions. — **Planned, not implemented.** `MetricsRegistry` (`packages/shared/src/metrics.ts`) is not imported by any app and the server exposes no `/metrics` endpoint (LE-91).
3. **Event Tracing**: `EventTracer` tracks parent-child event causal lineage across agents. — **Planned, not implemented.** `EventTracer` is used by no app (LE-91).
