export interface ValidationResult {
  allowed: boolean;
  requiresConfirmation: boolean;
  reason?: string;
}

function stripLeadingComments(sql: string): string {
  let s = sql.trimStart();
  while (true) {
    if (s.startsWith("--")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1).trimStart();
    } else if (s.startsWith("/*")) {
      const end = s.indexOf("*/");
      s = end === -1 ? "" : s.slice(end + 2).trimStart();
    } else {
      return s;
    }
  }
}

function hasAlwaysTrueWhereClause(query: string): boolean {
  const upper = query.toUpperCase();
  const m = upper.match(/\bWHERE\s+(.+?)(?:ORDER\s+BY|GROUP\s+BY|LIMIT|RETURNING|$)/i);
  if (!m || !m[1]) return false;

  const w = m[1].trim();

  if (/^TRUE$/.test(w)) return true;
  if (/^\d+$/.test(w) && w !== "0") return true;

  const eq = w.match(/^(['"]?)([^'"\s=]+)\1\s*=\s*(['"]?)([^'"\s=]+)\3$/);
  if (eq && eq[2] === eq[4]) return true;

  return false;
}

function isDDLQuery(query: string): { isDDL: boolean; statement: string | null } {
  const normalized = stripLeadingComments(query).toUpperCase();
  const patterns: Array<[RegExp, string]> = [
    [/^DROP\s+(TABLE|INDEX|DATABASE|SCHEMA|VIEW|TRIGGER|PROCEDURE|FUNCTION|EVENT|MATERIALIZED|TYPE|SEQUENCE|EXTENSION)/, "DROP"],
    [/^ALTER\s+(TABLE|INDEX|DATABASE|SCHEMA|VIEW|TRIGGER|PROCEDURE|FUNCTION|EVENT|MATERIALIZED|TYPE|SEQUENCE|ROLE|USER|EXTENSION)/, "ALTER"],
    [/^CREATE\s+(TABLE|INDEX|DATABASE|SCHEMA|VIEW|TRIGGER|PROCEDURE|FUNCTION|EVENT|MATERIALIZED|TYPE|SEQUENCE|ROLE|USER|EXTENSION|UNIQUE\s+INDEX)/, "CREATE"],
    [/^TRUNCATE/, "TRUNCATE"],
    [/^RENAME\s+TABLE/, "RENAME"],
    [/^GRANT\s+/, "GRANT"],
    [/^REVOKE\s+/, "REVOKE"],
  ];
  for (const [re, name] of patterns) {
    if (re.test(normalized)) return { isDDL: true, statement: name };
  }
  return { isDDL: false, statement: null };
}

const READ_ONLY_PREFIXES = ["SELECT", "WITH", "SHOW", "EXPLAIN", "VALUES", "TABLE"];

function ctesContainWrites(query: string): boolean {
  const upper = stripLeadingComments(query).toUpperCase();
  if (!upper.startsWith("WITH")) return false;
  return /\b(INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM|MERGE\s+INTO)\b/.test(upper);
}

export function validateReadQuery(query: string): ValidationResult {
  const normalized = stripLeadingComments(query).toUpperCase();
  const isReadPrefixed = READ_ONLY_PREFIXES.some((p) =>
    normalized === p || normalized.startsWith(p + " ") || normalized.startsWith(p + "\n") || normalized.startsWith(p + "\t") || normalized.startsWith(p + "(")
  );
  if (!isReadPrefixed) {
    return {
      allowed: false,
      requiresConfirmation: false,
      reason:
        "Only read-only queries (SELECT, WITH, SHOW, EXPLAIN, VALUES, TABLE) are allowed with execute_read_query. Use execute_write_query for writes.",
    };
  }

  if (ctesContainWrites(query)) {
    return {
      allowed: false,
      requiresConfirmation: false,
      reason:
        "Data-modifying CTEs (WITH clauses containing INSERT/UPDATE/DELETE/MERGE) are not allowed with execute_read_query.",
    };
  }

  return { allowed: true, requiresConfirmation: false };
}

export function validateWriteQuery(
  query: string,
  confirmed: boolean,
): ValidationResult {
  const normalized = stripLeadingComments(query).toUpperCase();

  if (normalized.startsWith("TRUNCATE")) {
    return {
      allowed: false,
      requiresConfirmation: false,
      reason: "TRUNCATE is not allowed. This operation cannot be undone.",
    };
  }

  const ddl = isDDLQuery(query);
  if (ddl.isDDL && ddl.statement !== "TRUNCATE") {
    if (!confirmed) {
      return {
        allowed: false,
        requiresConfirmation: true,
        reason: `${ddl.statement} is a schema-modifying statement and requires human confirmation. STOP and ask the user: "This ${ddl.statement} query will modify the database schema. Do you want me to proceed with: <show the exact query>?" Only retry with confirm_destructive: true after the user explicitly approves.`,
      };
    }
  }

  if (normalized.startsWith("DELETE")) {
    const hasWhere = /\bWHERE\b/i.test(query);
    if (!hasWhere) {
      return {
        allowed: false,
        requiresConfirmation: false,
        reason: "DELETE without a WHERE clause is not allowed (would affect the entire table).",
      };
    }
    if (hasAlwaysTrueWhereClause(query)) {
      return {
        allowed: false,
        requiresConfirmation: false,
        reason: "DELETE with an always-true WHERE clause (e.g. WHERE 1=1) is not allowed (would affect the entire table).",
      };
    }
    if (!confirmed) {
      return {
        allowed: false,
        requiresConfirmation: true,
        reason: 'DELETE queries require human confirmation. STOP and ask the user: "This DELETE query will modify data. Do you want me to proceed with: <show the exact query>?" Only retry with confirm_destructive: true after the user explicitly approves.',
      };
    }
  }

  if (normalized.startsWith("UPDATE")) {
    const hasWhere = /\bWHERE\b/i.test(query);
    if (!hasWhere) {
      return {
        allowed: false,
        requiresConfirmation: false,
        reason: "UPDATE without a WHERE clause is not allowed (would affect the entire table).",
      };
    }
    if (hasAlwaysTrueWhereClause(query)) {
      return {
        allowed: false,
        requiresConfirmation: false,
        reason: "UPDATE with an always-true WHERE clause (e.g. WHERE 1=1) is not allowed (would affect the entire table).",
      };
    }
  }

  return { allowed: true, requiresConfirmation: false };
}
