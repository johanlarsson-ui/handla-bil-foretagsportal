import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";

const { Pool } = pg;

function toPgSql(sql) {
  let out = "";
  let idx = 0;
  let inSingle = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingle && sql[i + 1] === "'") {
        out += "'";
        i++;
      } else {
        inSingle = !inSingle;
      }
    } else if (ch === "?" && !inSingle) {
      idx++;
      out += `$${idx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

export function createDb({ dataDir }) {
  const databaseUrl = String(process.env.DATABASE_URL || "").trim();
  const isPostgres = Boolean(databaseUrl);

  if (isPostgres) {
    const needsSsl =
      /\.render\.com|sslmode=require/i.test(databaseUrl) ||
      process.env.DATABASE_SSL === "true";

    const pool = new Pool({
      connectionString: databaseUrl,
      ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    });

    function wrapClient(client) {
      return {
        async get(sql, params = []) {
          const res = await client.query(toPgSql(sql), params);
          return res.rows[0] ?? null;
        },
        async all(sql, params = []) {
          const res = await client.query(toPgSql(sql), params);
          return res.rows;
        },
        async run(sql, params = []) {
          const res = await client.query(toPgSql(sql), params);
          return { rowCount: res.rowCount ?? 0 };
        },
        async insert(sql, params = []) {
          const hasReturning = /\bRETURNING\b/i.test(sql);
          const finalSql = hasReturning ? sql : `${sql.trim().replace(/;$/, "")} RETURNING id`;
          const res = await client.query(toPgSql(finalSql), params);
          return Number(res.rows[0]?.id);
        },
      };
    }

    const base = wrapClient(pool);

    return {
      engine: "postgres",
      ...base,
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn(wrapClient(client));
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          client.release();
        }
      },
      async init() {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS callbacks (
            id SERIAL PRIMARY KEY,
            phone TEXT NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            page TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS customers (
            id SERIAL PRIMARY KEY,
            org_nr_normalized TEXT NOT NULL UNIQUE,
            org_nr TEXT NOT NULL,
            company_name TEXT NOT NULL,
            normalized_name TEXT NOT NULL,
            owner TEXT NOT NULL DEFAULT 'johan',
            contact_name TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            fleet_summary TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_by TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS submissions (
            id SERIAL PRIMARY KEY,
            public_token TEXT NOT NULL UNIQUE,
            case_code TEXT,
            company_name TEXT NOT NULL,
            contact_name TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT NOT NULL,
            city TEXT,
            sale_timing TEXT,
            contact_preference TEXT NOT NULL DEFAULT 'email',
            vehicle_category TEXT NOT NULL DEFAULT 'personbil',
            assigned_to TEXT NOT NULL DEFAULT 'johan',
            customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
            org_nr TEXT,
            status TEXT NOT NULL DEFAULT 'Ny',
            notes TEXT NOT NULL DEFAULT '',
            bid_updated_by TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS cars (
            id SERIAL PRIMARY KEY,
            submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
            registration_number TEXT NOT NULL,
            mileage INTEGER NOT NULL,
            remaining_debt INTEGER,
            remaining_debt_vat TEXT,
            towbar TEXT,
            summer_winter_wheels TEXT,
            vat_leasing TEXT,
            two_keys TEXT,
            service_history TEXT,
            notes TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            bid_amount INTEGER,
            bid_valid_until TEXT,
            bid_comment TEXT,
            bid_published_at TEXT,
            customer_decision TEXT,
            customer_decision_at TEXT,
            customer_comment TEXT,
            customer_counter_amount INTEGER,
            customer_pickup_date TEXT
          );
        `);

        await pool.query(`
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS city TEXT;
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS sale_timing TEXT;
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS case_code TEXT;
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS bid_updated_by TEXT;
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS contact_preference TEXT NOT NULL DEFAULT 'email';
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS vehicle_category TEXT NOT NULL DEFAULT 'personbil';
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS assigned_to TEXT NOT NULL DEFAULT 'johan';
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
          ALTER TABLE submissions ADD COLUMN IF NOT EXISTS org_nr TEXT;

          ALTER TABLE cars ADD COLUMN IF NOT EXISTS two_keys TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS remaining_debt_vat TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS service_history TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS bid_amount INTEGER;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS bid_valid_until TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS bid_comment TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS bid_published_at TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS customer_decision TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS customer_decision_at TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS customer_comment TEXT;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS customer_counter_amount INTEGER;
          ALTER TABLE cars ADD COLUMN IF NOT EXISTS customer_pickup_date TEXT;

          CREATE INDEX IF NOT EXISTS idx_cars_submission ON cars(submission_id);
          CREATE INDEX IF NOT EXISTS idx_submissions_created ON submissions(created_at DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_case_code ON submissions(case_code);
          CREATE INDEX IF NOT EXISTS idx_submissions_assigned ON submissions(assigned_to);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_org_nr ON customers(org_nr_normalized);
          CREATE INDEX IF NOT EXISTS idx_customers_norm_name ON customers(normalized_name);
          CREATE INDEX IF NOT EXISTS idx_customers_owner ON customers(owner);
        `);
      },
      async close() {
        await pool.end();
      },
    };
  }

  // SQLite local fallback
  fs.mkdirSync(dataDir, { recursive: true });
  const sqlite = new DatabaseSync(path.join(dataDir, "handla-bil.db"));

  function ensureColumn(table, column, definition) {
    const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((item) => item.name === column)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  const sqliteClient = {
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const info = sqlite.prepare(sql).run(...params);
      return { rowCount: Number(info.changes ?? 0) };
    },
    async insert(sql, params = []) {
      const info = sqlite.prepare(sql).run(...params);
      return Number(info.lastInsertRowid);
    },
  };

  return {
    engine: "sqlite",
    ...sqliteClient,
    async transaction(fn) {
      sqlite.exec("BEGIN");
      try {
        const result = await fn(sqliteClient);
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    async init() {
      sqlite.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS callbacks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          phone TEXT NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          page TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS customers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          org_nr_normalized TEXT NOT NULL UNIQUE,
          org_nr TEXT NOT NULL,
          company_name TEXT NOT NULL,
          normalized_name TEXT NOT NULL,
          owner TEXT NOT NULL DEFAULT 'johan',
          contact_name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          fleet_summary TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS submissions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          public_token TEXT NOT NULL UNIQUE,
          company_name TEXT NOT NULL,
          contact_name TEXT NOT NULL,
          email TEXT NOT NULL,
          phone TEXT NOT NULL,
          city TEXT,
          sale_timing TEXT,
          status TEXT NOT NULL DEFAULT 'Ny',
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cars (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          submission_id INTEGER NOT NULL,
          registration_number TEXT NOT NULL,
          mileage INTEGER NOT NULL,
          remaining_debt INTEGER,
          towbar TEXT,
          summer_winter_wheels TEXT,
          vat_leasing TEXT,
          two_keys TEXT,
          service_history TEXT,
          notes TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_cars_submission ON cars(submission_id);
        CREATE INDEX IF NOT EXISTS idx_submissions_created ON submissions(created_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_org_nr ON customers(org_nr_normalized);
        CREATE INDEX IF NOT EXISTS idx_customers_norm_name ON customers(normalized_name);
        CREATE INDEX IF NOT EXISTS idx_customers_owner ON customers(owner);
      `);

      ensureColumn("submissions", "city", "TEXT");
      ensureColumn("submissions", "sale_timing", "TEXT");
      ensureColumn("submissions", "case_code", "TEXT");
      ensureColumn("submissions", "bid_updated_by", "TEXT");
      ensureColumn("submissions", "contact_preference", "TEXT NOT NULL DEFAULT 'email'");
      ensureColumn("submissions", "vehicle_category", "TEXT NOT NULL DEFAULT 'personbil'");
      ensureColumn("submissions", "assigned_to", "TEXT NOT NULL DEFAULT 'johan'");
      ensureColumn("submissions", "customer_id", "INTEGER");
      ensureColumn("submissions", "org_nr", "TEXT");

      ensureColumn("cars", "two_keys", "TEXT");
      ensureColumn("cars", "remaining_debt_vat", "TEXT");
      ensureColumn("cars", "service_history", "TEXT");
      ensureColumn("cars", "bid_amount", "INTEGER");
      ensureColumn("cars", "bid_valid_until", "TEXT");
      ensureColumn("cars", "bid_comment", "TEXT");
      ensureColumn("cars", "bid_published_at", "TEXT");
      ensureColumn("cars", "customer_decision", "TEXT");
      ensureColumn("cars", "customer_decision_at", "TEXT");
      ensureColumn("cars", "customer_comment", "TEXT");
      ensureColumn("cars", "customer_counter_amount", "INTEGER");
      ensureColumn("cars", "customer_pickup_date", "TEXT");

      sqlite.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_case_code ON submissions(case_code);
        CREATE INDEX IF NOT EXISTS idx_submissions_assigned ON submissions(assigned_to);
      `);
    },
    async close() {
      sqlite.close();
    },
  };
}
