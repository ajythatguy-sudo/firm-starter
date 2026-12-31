import fs from 'node:fs'
import path from 'node:path'
import * as ts from 'typescript'

import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const schemaRelative =
  'src/lib/account-link-generation-schema.ts'
const resetRouteRelative = 'src/app/api/db-reset/route.ts'

const protectedEpochColumns = [
  'account_identity_incarnation',
  'account_link_generation',
  'volumetrica_identity_incarnation',
  'volumetrica_identity_generation',
] as const

const expectedResetTruncateAllowlist = [
  'provisioning_queue',
  'provisioning_locks',
  'trades',
  'daily_snapshots',
  'activation_invoices',
  'payout_requests',
  'commissions',
  'payments',
  'accounts',
  'kyc_logs',
  'webhook_logs',
  'stripe_processed_events',
  'email_verification_codes',
  'password_reset_tokens',
  'rate_limits',
] as const

const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

function listProductionTypeScriptFiles(
  directory = path.join(root, 'src'),
): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(directory, {
    withFileTypes: true,
  })) {
    if (entry.name === '__tests__') continue
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...listProductionTypeScriptFiles(absolute))
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      files.push(path.relative(root, absolute))
    }
  }
  return files.sort()
}

function scriptKind(relative: string): ts.ScriptKind {
  return relative.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS
}

function parse(relative: string): ts.SourceFile {
  return ts.createSourceFile(
    relative,
    read(relative),
    ts.ScriptTarget.Latest,
    true,
    scriptKind(relative),
  )
}

function maskComments(source: string): string {
  const output = [...source]
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    source,
  )

  for (
    let token = scanner.scan();
    token !== ts.SyntaxKind.EndOfFileToken;
    token = scanner.scan()
  ) {
    if (
      token !== ts.SyntaxKind.SingleLineCommentTrivia
      && token !== ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      continue
    }
    for (
      let index = scanner.getTokenPos();
      index < scanner.getTextPos();
      index += 1
    ) {
      if (output[index] !== '\n' && output[index] !== '\r') {
        output[index] = ' '
      }
    }
  }

  return output.join('')
}

function readStringArrayVariable(
  relative: string,
  variableName: string,
): string[] {
  let values: string[] | undefined

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === variableName
    ) {
      if (!node.initializer || !ts.isArrayLiteralExpression(node.initializer)) {
        throw new Error(`${variableName} must remain a literal array`)
      }
      values = node.initializer.elements.map((element) => {
        if (!ts.isStringLiteralLike(element)) {
          throw new Error(
            `${variableName} may contain only literal table names`,
          )
        }
        return element.text
      })
      return
    }
    ts.forEachChild(node, visit)
  }

  visit(parse(relative))
  if (!values) {
    throw new Error(`Could not find ${variableName} in ${relative}`)
  }
  return values
}

function collectLiteralText(relative: string): string[] {
  const literals: string[] = []

  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      literals.push(node.text)
      return
    }
    if (ts.isTemplateExpression(node)) {
      literals.push(
        node.head.text
        + node.templateSpans
          .map((span) => `\${expression}${span.literal.text}`)
          .join(''),
      )
      for (const span of node.templateSpans) {
        visit(span.expression)
      }
      return
    }
    ts.forEachChild(node, visit)
  }

  visit(parse(relative))
  return literals
}

function countToken(source: string, token: string): number {
  return source.split(token).length - 1
}

describe('account-link identity production inventory', () => {
  const productionFiles = listProductionTypeScriptFiles()

  it('has no literal production DELETE FROM accounts sink', () => {
    const literalAccountDelete =
      /\bDELETE\s+FROM\s+(?:(?:"?public"?)\s*\.\s*)?"?accounts"?(?![\w$])/i

    const offenders = productionFiles.filter((relative) =>
      literalAccountDelete.test(maskComments(read(relative))),
    )

    expect(offenders).toEqual([])
  })

  it('keeps the dev reset account truncation on one exact static allowlist', () => {
    expect(
      readStringArrayVariable(resetRouteRelative, 'tablesToTruncate'),
    ).toEqual(expectedResetTruncateAllowlist)

    const route = maskComments(read(resetRouteRelative))
    expect(route).toContain(
      'await sql.query(`TRUNCATE TABLE ${table} CASCADE`)',
    )
    expect(route.match(/['"]accounts['"]/g)).toHaveLength(1)

    for (const requiredGate of [
      "process.env.NODE_ENV === 'production'",
      "vercelEnv === 'production'",
      'process.env.DB_INIT_SECRET',
      'crypto.timingSafeEqual',
      "body.confirm !== 'yes'",
    ]) {
      expect(route).toContain(requiredGate)
    }

    expect(route).not.toMatch(/\bRESTART\s+IDENTITY\b/i)
    expect(route).not.toMatch(/\bSETVAL\s*\(/i)
    expect(route).not.toMatch(/\bALTER\s+SEQUENCE\b/i)
    expect(route).not.toMatch(/\bDROP\s+SEQUENCE\b/i)
    expect(expectedResetTruncateAllowlist).not.toContain(
      'provider_identity_incarnation_allocations',
    )
  })

  it('allows protected epoch columns outside the schema only at row mapping', () => {
    const nonSchemaFiles = productionFiles.filter(
      (relative) => relative !== schemaRelative,
    )
    const db = read('src/lib/db.ts')

    for (const column of protectedEpochColumns) {
      const occurrences = nonSchemaFiles.flatMap((relative) => {
        const count = countToken(read(relative), column)
        return Array.from({ length: count }, () => relative)
      })

      expect(occurrences).toEqual([
        'src/lib/db.ts',
        'src/lib/db.ts',
      ])
      expect(db).toContain(`row.${column}`)

      const relation = column.startsWith('account_')
        ? 'accounts'
        : 'users'
      expect(db).toContain(`'${relation}.${column}'`)
    }
  })

  it('has no protected epoch SQL mutation outside the authority module', () => {
    const mutationKeyword =
      /\b(?:INSERT\s+INTO|UPDATE|MERGE\s+INTO|COPY|ALTER\s+TABLE)\b/i
    const offenders: string[] = []

    for (const relative of productionFiles) {
      if (relative === schemaRelative) continue
      for (const literal of collectLiteralText(relative)) {
        if (
          mutationKeyword.test(literal)
          && protectedEpochColumns.some((column) =>
            literal.includes(column),
          )
        ) {
          offenders.push(relative)
        }
      }
    }

    expect([...new Set(offenders)].sort()).toEqual([])
  })

  it('keeps the schema authority reachable only through db initialization', () => {
    const importers = productionFiles.filter((relative) =>
      relative !== schemaRelative
      && read(relative).includes('account-link-generation-schema'),
    )

    expect(importers).toEqual(['src/lib/db.ts'])
  })
})
