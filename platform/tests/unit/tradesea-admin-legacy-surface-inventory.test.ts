import fs from 'node:fs'
import path from 'node:path'
import * as ts from 'typescript'

import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')

const ADMISSION_MODULE = '@/lib/admin-legacy-account-admission'
const ADMISSION_FUNCTION = 'admitLegacyAdminAccountStrict'

interface RouteContract {
  label: string
  relative: string
  supportedProviders: readonly string[]
  sinks: readonly RegExp[]
}

const ROUTES: readonly RouteContract[] = [
  {
    label: 'shared Volumetrica/WealthCharts status route',
    relative: 'src/app/api/admin/accounts/volumetrica/route.ts',
    supportedProviders: ['volumetrica', 'wealthcharts'],
    sinks: [
      /\bbillingRefreshUserId\s*=(?!=)/,
      /\bawait\s+(?:volumetrica|wc)\.[A-Za-z_$][\w$]*\s*\(/,
      /\bawait\s+(?:updateAccount|createAccount|createActivationInvoice|updateActivationInvoice|setAccountFailedWithResetWindow|deactivateWealthchartsSeatIfIdle|refreshUserBillingState|logWebhook|stampAdminReactivated|sendEvaluationPassedEmail|sendEvaluationFailedEmail|sendFundedAccountActivatedEmail|sendActivationFeeEmail)\s*\(/,
    ],
  },
  {
    label: 'funded-account reprovision',
    relative:
      'src/app/api/admin/accounts/reprovision-vol-funded/route.ts',
    supportedProviders: ['volumetrica'],
    sinks: [
      /\bawait\s+volumetrica\.[A-Za-z_$][\w$]*\s*\(/,
      /\bawait\s+(?:updateAccount|logWebhook)\s*\(/,
    ],
  },
  {
    label: 'Volumetrica relink',
    relative:
      'src/app/api/admin/accounts/relink-volumetrica/route.ts',
    supportedProviders: ['volumetrica'],
    sinks: [
      /\bawait\s+volumetrica\.[A-Za-z_$][\w$]*\s*\(/,
      /\bawait\s+sql\.query\s*\(/,
      /\bawait\s+logWebhook\s*\(/,
    ],
  },
  {
    label: 'schedule change',
    relative: 'src/app/api/admin/accounts/schedule/route.ts',
    supportedProviders: ['volumetrica'],
    sinks: [/\bawait\s+changeAccountSchedule\s*\(/],
  },
  {
    label: 'account cancellation',
    relative: 'src/app/api/admin/accounts/cancel/route.ts',
    supportedProviders: ['volumetrica'],
    sinks: [
      /\bawait\s+sql\s*`/,
      /\bawait\s+volumetrica\.[A-Za-z_$][\w$]*\s*\(/,
      /\bawait\s+(?:updateAccount|logWebhook)\s*\(/,
    ],
  },
  {
    label: 'account deletion',
    relative: 'src/app/api/admin/accounts/delete/route.ts',
    supportedProviders: ['volumetrica'],
    sinks: [
      /\bawait\s+volumetrica\.[A-Za-z_$][\w$]*\s*\(/,
      /\bawait\s+deleteAccount\s*\(/,
    ],
  },
  {
    label: 'trade backfill',
    relative:
      'src/app/api/admin/accounts/backfill-trades/route.ts',
    supportedProviders: ['volumetrica'],
    sinks: [
      /\bawait\s+(?:getHistoricalTrades|getSymbolMap|createTrade)\s*\(/,
    ],
  },
  {
    label: 'account report',
    relative: 'src/app/api/admin/accounts/report/route.ts',
    supportedProviders: ['volumetrica'],
    sinks: [
      /\bgetAccountReport\s*\(/,
      /\bgetAccountDailySnapshots\s*\(/,
    ],
  },
] as const

function parse(
  relative: string,
  scriptKind: ts.ScriptKind = ts.ScriptKind.TS,
): ts.SourceFile {
  return ts.createSourceFile(
    relative,
    read(relative),
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  )
}

function maskComments(source: string): string {
  const masked = [...source]
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.JSX,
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
      if (masked[index] !== '\n' && masked[index] !== '\r') {
        masked[index] = ' '
      }
    }
  }

  return masked.join('')
}

function namedImportExists(
  sourceFile: ts.SourceFile,
  moduleName: string,
  importedName: string,
): boolean {
  return sourceFile.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== moduleName
    ) {
      return false
    }
    const bindings = statement.importClause?.namedBindings
    return ts.isNamedImports(bindings)
      && bindings.elements.some(
        (element) => element.name.text === importedName,
      )
  })
}

function callsNamed(
  sourceFile: ts.SourceFile,
  functionName: string,
): ts.CallExpression[] {
  const calls: ts.CallExpression[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === functionName
    ) {
      calls.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return calls
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isNonNullExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function supportedProvidersFrom(
  call: ts.CallExpression,
): string[] | null {
  const input = call.arguments[0]
  if (!input) return null
  const object = unwrapExpression(input)
  if (!ts.isObjectLiteralExpression(object)) return null

  const property = object.properties.find(
    (candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate)
      && (
        (
          ts.isIdentifier(candidate.name)
          && candidate.name.text === 'supportedProviders'
        )
        || (
          ts.isStringLiteral(candidate.name)
          && candidate.name.text === 'supportedProviders'
        )
      ),
  )
  if (!property) return null

  const initializer = unwrapExpression(property.initializer)
  if (!ts.isArrayLiteralExpression(initializer)) return null
  const values: string[] = []
  for (const element of initializer.elements) {
    const value = unwrapExpression(element)
    if (!ts.isStringLiteralLike(value)) return null
    values.push(value.text)
  }
  return values
}

function admissionBinding(
  call: ts.CallExpression,
): string | null {
  const awaited = call.parent
  if (!ts.isAwaitExpression(awaited)) return null
  const declaration = awaited.parent
  return (
    ts.isVariableDeclaration(declaration)
    && ts.isIdentifier(declaration.name)
  )
    ? declaration.name.text
    : null
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function assertAdmissionBeforeSinks(contract: RouteContract): {
  source: string
  sourceFile: ts.SourceFile
  call: ts.CallExpression
  binding: string
} {
  const source = read(contract.relative)
  const masked = maskComments(source)
  const sourceFile = parse(contract.relative)

  expect(
    namedImportExists(
      sourceFile,
      ADMISSION_MODULE,
      ADMISSION_FUNCTION,
    ),
    `${contract.relative} must import ${ADMISSION_FUNCTION}`,
  ).toBe(true)

  const calls = callsNamed(sourceFile, ADMISSION_FUNCTION)
  expect(
    calls,
    `${contract.relative} must have one auditable admission point`,
  ).toHaveLength(1)
  const call = calls[0]
  const binding = admissionBinding(call)
  expect(
    binding,
    `${contract.relative} must await and bind its admission result`,
  ).not.toBeNull()

  expect(
    supportedProvidersFrom(call),
    `${contract.relative} supported-provider contract drifted`,
  ).toEqual(contract.supportedProviders)

  const sinkPositions = contract.sinks
    .map((sink) => masked.search(sink))
    .filter((position) => position >= 0)
  expect(
    sinkPositions.length,
    `${contract.relative} no longer contains an inventoried sink`,
  ).toBeGreaterThan(0)

  const firstSink = Math.min(...sinkPositions)
  expect(
    call.getStart(sourceFile),
    `${contract.relative} admits only after a legacy vendor/local sink`,
  ).toBeLessThan(firstSink)

  const denialRegion = masked.slice(call.getEnd(), firstSink)
  const escapedBinding = escapeRegex(binding!)
  expect(
    denialRegion,
    `${contract.relative} must branch on the bound admission result`,
  ).toMatch(new RegExp(
    String.raw`if\s*\(\s*(?:!\s*${escapedBinding}\.ok|${escapedBinding}\.ok\s*===\s*false|false\s*===\s*${escapedBinding}\.ok)\s*\)`,
  ))
  expect(
    denialRegion,
    `${contract.relative} must return the admission body before sinks`,
  ).toMatch(new RegExp(
    String.raw`return\s+NextResponse\.json\s*\(\s*${escapedBinding}\.body\b`,
  ))
  expect(
    denialRegion,
    `${contract.relative} must preserve the admission HTTP status`,
  ).toMatch(new RegExp(
    String.raw`\bstatus\s*:\s*${escapedBinding}\.status\b`,
  ))

  return {
    source,
    sourceFile,
    call,
    binding: binding!,
  }
}

describe('TradeSea legacy admin account surface inventory', () => {
  it('keeps the inventory pinned to the eight approved account routes', () => {
    expect(ROUTES.map(({ relative }) => relative)).toEqual([
      'src/app/api/admin/accounts/volumetrica/route.ts',
      'src/app/api/admin/accounts/reprovision-vol-funded/route.ts',
      'src/app/api/admin/accounts/relink-volumetrica/route.ts',
      'src/app/api/admin/accounts/schedule/route.ts',
      'src/app/api/admin/accounts/cancel/route.ts',
      'src/app/api/admin/accounts/delete/route.ts',
      'src/app/api/admin/accounts/backfill-trades/route.ts',
      'src/app/api/admin/accounts/report/route.ts',
    ])
  })

  it('keeps relink POST-only and physically free of account-link mutation code', () => {
    const relative =
      'src/app/api/admin/accounts/relink-volumetrica/route.ts'
    const source = read(relative)
    const masked = maskComments(source)
    const sourceFile = parse(relative)
    const exportedHandlers = sourceFile.statements.flatMap((statement) => {
      if (
        !ts.isFunctionDeclaration(statement)
        || !statement.name
        || !statement.modifiers?.some(
          modifier => modifier.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        return []
      }
      return [statement.name.text]
    })

    expect(exportedHandlers).toEqual(['POST'])
    expect(masked).not.toMatch(
      /\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+accounts\b/i,
    )
    expect(masked).not.toMatch(
      /\bimport\s*\{[^}]*\b(?:updateAccount|logWebhook)\b[^}]*\}\s*from\b/s,
    )
    expect(masked).toContain("code: 'relink_apply_not_enabled'")
  })

  it.each(ROUTES)(
    '$label admits the provider before its first legacy sink',
    (contract) => {
      assertAdmissionBeforeSinks(contract)
    },
  )

  it('keeps the shared status route on canonical Vol/WC dispatch and arms billing refresh only after admission', () => {
    const contract = ROUTES[0]
    const {
      source,
      sourceFile,
      call,
      binding,
    } = assertAdmissionBeforeSinks(contract)
    const masked = maskComments(source)
    const escapedBinding = escapeRegex(binding)

    expect(masked).toMatch(new RegExp(
      String.raw`\b${escapedBinding}\.provider\s*===\s*['"]wealthcharts['"]`,
    ))
    expect(masked).toMatch(/\bwc\.modifyWcAccountWithLeaseHeld\s*\(/)
    expect(masked).toMatch(/\bwithWealthchartsAccountMutationLease\s*\(/)
    expect(masked).toMatch(/\bvolumetrica\.[A-Za-z_$][\w$]*\s*\(/)

    const assignments = [
      ...masked.matchAll(/\bbillingRefreshUserId\s*=(?!=)/g),
    ]
    expect(
      assignments.length,
      'the status route must retain its billing refresh',
    ).toBeGreaterThan(0)
    for (const assignment of assignments) {
      expect(
        assignment.index,
        'billing refresh was armed before provider admission',
      ).toBeGreaterThan(call.getStart(sourceFile))
    }
  })
})

type KnownValue = boolean | string | typeof UNKNOWN
const UNKNOWN = Symbol('unknown')

function declarationScope(node: ts.Node): ts.Node {
  let current: ts.Node | undefined = node.parent
  while (current) {
    if (
      ts.isBlock(current)
      || ts.isSourceFile(current)
      || ts.isFunctionLike(current)
    ) {
      return current
    }
    current = current.parent
  }
  return node.getSourceFile()
}

function visibleBinding(
  sourceFile: ts.SourceFile,
  name: string,
  at: ts.Node,
): ts.Expression | null {
  let best: ts.VariableDeclaration | null = null
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === name
      && node.initializer
      && node.getStart(sourceFile) < at.getStart(sourceFile)
    ) {
      const scope = declarationScope(node)
      const usePosition = at.getStart(sourceFile)
      if (
        scope.getStart(sourceFile) <= usePosition
        && scope.getEnd() >= usePosition
        && (
          best === null
          || node.getStart(sourceFile) > best.getStart(sourceFile)
        )
      ) {
        best = node
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return best?.initializer ?? null
}

function valueForCanonicalTradesea(
  expression: ts.Expression,
  sourceFile: ts.SourceFile,
  seenBindings = new Set<string>(),
): KnownValue {
  const node = unwrapExpression(expression)

  if (ts.isStringLiteralLike(node)) return node.text
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false

  if (
    ts.isPropertyAccessExpression(node)
    && ts.isIdentifier(node.expression)
    && node.expression.text === 'a'
    && node.name.text === 'provider'
  ) {
    return 'tradesea'
  }

  if (ts.isElementAccessExpression(node)) {
    const owner = unwrapExpression(node.expression)
    const key = node.argumentExpression
      ? unwrapExpression(node.argumentExpression)
      : null
    if (
      ts.isIdentifier(owner)
      && owner.text === 'a'
      && key
      && ts.isStringLiteralLike(key)
      && key.text === 'provider'
    ) {
      return 'tradesea'
    }
  }

  if (ts.isIdentifier(node)) {
    if (seenBindings.has(node.text)) return UNKNOWN
    const initializer = visibleBinding(sourceFile, node.text, node)
    if (!initializer) return UNKNOWN
    const nextSeen = new Set(seenBindings)
    nextSeen.add(node.text)
    return valueForCanonicalTradesea(
      initializer,
      sourceFile,
      nextSeen,
    )
  }

  if (
    ts.isPrefixUnaryExpression(node)
    && node.operator === ts.SyntaxKind.ExclamationToken
  ) {
    const operand = valueForCanonicalTradesea(
      node.operand,
      sourceFile,
      seenBindings,
    )
    return typeof operand === 'boolean' ? !operand : UNKNOWN
  }

  if (!ts.isBinaryExpression(node)) return UNKNOWN
  const left = valueForCanonicalTradesea(
    node.left,
    sourceFile,
    seenBindings,
  )
  const right = valueForCanonicalTradesea(
    node.right,
    sourceFile,
    seenBindings,
  )

  switch (node.operatorToken.kind) {
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.EqualsEqualsToken:
      return left !== UNKNOWN && right !== UNKNOWN
        ? left === right
        : UNKNOWN
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
      return left !== UNKNOWN && right !== UNKNOWN
        ? left !== right
        : UNKNOWN
    case ts.SyntaxKind.AmpersandAmpersandToken:
      if (left === false || right === false) return false
      if (left === true && right === true) return true
      return UNKNOWN
    case ts.SyntaxKind.BarBarToken:
      if (left === true || right === true) return true
      if (left === false && right === false) return false
      return UNKNOWN
    default:
      return UNKNOWN
  }
}

function isHiddenForCanonicalTradesea(
  node: ts.Node,
  sourceFile: ts.SourceFile,
): boolean {
  let child = node
  let parent = node.parent

  while (parent) {
    if (
      ts.isBinaryExpression(parent)
      && parent.operatorToken.kind
        === ts.SyntaxKind.AmpersandAmpersandToken
      && child === parent.right
      && valueForCanonicalTradesea(parent.left, sourceFile) === false
    ) {
      return true
    }

    if (ts.isConditionalExpression(parent)) {
      const condition = valueForCanonicalTradesea(
        parent.condition,
        sourceFile,
      )
      if (
        (child === parent.whenTrue && condition === false)
        || (child === parent.whenFalse && condition === true)
      ) {
        return true
      }
    }

    if (ts.isIfStatement(parent)) {
      const condition = valueForCanonicalTradesea(
        parent.expression,
        sourceFile,
      )
      if (
        (child === parent.thenStatement && condition === false)
        || (child === parent.elseStatement && condition === true)
      ) {
        return true
      }
    }

    child = parent
    parent = parent.parent
  }

  return false
}

type LegacyUiCategory = 'status' | 'delete' | 'backfill' | 'report'

interface LegacyUiAction {
  category: LegacyUiCategory
  call: ts.CallExpression
}

function objectStringProperty(
  object: ts.ObjectLiteralExpression,
  name: string,
): string | null {
  const property = object.properties.find(
    (candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate)
      && (
        (
          ts.isIdentifier(candidate.name)
          && candidate.name.text === name
        )
        || (
          ts.isStringLiteral(candidate.name)
          && candidate.name.text === name
        )
      ),
  )
  if (!property) return null
  const initializer = unwrapExpression(property.initializer)
  return ts.isStringLiteralLike(initializer)
    ? initializer.text
    : null
}

function literalArgument(
  call: ts.CallExpression,
  index: number,
): string | null {
  const argument = call.arguments[index]
  if (!argument) return null
  const expression = unwrapExpression(argument)
  return ts.isStringLiteralLike(expression)
    ? expression.text
    : null
}

function legacyUiActions(
  sourceFile: ts.SourceFile,
): LegacyUiAction[] {
  const actions: LegacyUiAction[] = []
  const visit = (node: ts.Node) => {
    if (!ts.isCallExpression(node)) {
      ts.forEachChild(node, visit)
      return
    }

    const text = node.getText(sourceFile)
    const callee = ts.isIdentifier(node.expression)
      ? node.expression.text
      : null
    if (!/\ba\.(?:id|volumetricaAccountId)\b/.test(text)) {
      ts.forEachChild(node, visit)
      return
    }

    if (callee === 'volAction') {
      actions.push({ category: 'status', call: node })
    } else if (callee === 'setConfirmAction') {
      const input = node.arguments[0]
        ? unwrapExpression(node.arguments[0])
        : null
      const actionType = input && ts.isObjectLiteralExpression(input)
        ? objectStringProperty(input, 'type')
        : null
      if (
        actionType === 'pass'
        || actionType === 'fail'
        || actionType === 'disable'
      ) {
        actions.push({ category: 'status', call: node })
      } else if (actionType === 'delete') {
        actions.push({ category: 'delete', call: node })
      }
    } else if (callee === 'apiAction') {
      const endpoint = literalArgument(node, 0)
      if (endpoint === '/api/admin/accounts/volumetrica') {
        actions.push({ category: 'status', call: node })
      } else if (endpoint === '/api/admin/accounts/backfill-trades') {
        actions.push({ category: 'backfill', call: node })
      } else if (endpoint === '/api/admin/accounts/report') {
        actions.push({ category: 'report', call: node })
      }
    }

    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return actions
}

describe('LegacyAdminPage canonical TradeSea presentation', () => {
  it('does not render legacy status, delete, backfill, or report controls for TradeSea rows', () => {
    const relative = 'src/components/admin/LegacyAdminPage.tsx'
    const sourceFile = parse(relative, ts.ScriptKind.TSX)
    const actions = legacyUiActions(sourceFile)
    const categories = [...new Set(
      actions.map(({ category }) => category),
    )].sort()

    expect(
      categories,
      'the source inventory must continue covering every legacy control class',
    ).toEqual(['backfill', 'delete', 'report', 'status'])

    for (const { category, call } of actions) {
      const location = sourceFile.getLineAndCharacterOfPosition(
        call.getStart(sourceFile),
      )
      expect(
        isHiddenForCanonicalTradesea(call, sourceFile),
        `${category} control at ${relative}:${location.line + 1} is visible to canonical TradeSea accounts`,
      ).toBe(true)
    }
  })
})
