import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const scriptPath = fileURLToPath(import.meta.url)
const repositoryRoot = path.resolve(path.dirname(scriptPath), '../..')
export const TRADESEA_REPOSITORY_ROOT = repositoryRoot

const EXPECTED_ACCOUNT_LINK_REHEARSAL_SOURCE_SHA256 = {
  observer:
    'f3bdbad2d148f18a67128db1ba51b16ffd53c5b3f76fb967dff108e33bd7e08e',
  snapshot:
    '0cc4e1b04cbdb6db3920d72bd50478032acfbdbb3dfc36344bb959cf58b25ba5',
  schema:
    'd0099023fab44806c66c588d5223b086d4e8c2c1d9284d4f6f24d921de84b9f9',
}

export const DEFAULT_PERMIT_CONFIG_PATH = path.join(
  repositoryRoot,
  'config/tradesea-release-permits.json',
)

export const DEFAULT_PUBLIC_FLAGS_PATH = path.join(
  repositoryRoot,
  'src/lib/tradesea-flags.ts',
)

export const DEFAULT_ACCOUNT_LINK_INSTALL_POLICY_PATH = path.join(
  repositoryRoot,
  'src/lib/account-link-generation-install-policy.ts',
)

export const DEFAULT_ACCOUNT_LINK_DB_PATH = path.join(
  repositoryRoot,
  'src/lib/db.ts',
)

export const DEFAULT_ACCOUNT_LINK_SCHEMA_PATH = path.join(
  repositoryRoot,
  'src/lib/account-link-generation-schema.ts',
)

export const DEFAULT_ACCOUNT_LINK_REHEARSAL_OBSERVER_PATH = path.join(
  repositoryRoot,
  'scripts/tradesea/account-link-identity-rehearsal-observer.ts',
)

export const DEFAULT_ACCOUNT_LINK_REHEARSAL_SNAPSHOT_PATH = path.join(
  repositoryRoot,
  'scripts/tradesea/account-link-identity-rehearsal-snapshot.ts',
)

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function equalStringArrays(left, right) {
  return (
    left.length === right.length
    && left.every((value, index) => value === right[index])
  )
}

function exportedPublicCeilingDeclarations(publicFlagsSource) {
  const sourceFile = ts.createSourceFile(
    DEFAULT_PUBLIC_FLAGS_PATH,
    publicFlagsSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const declarations = []

  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue
    const exported = statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    )
    const constant =
      (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
    if (!exported || !constant) continue

    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name)
        && declaration.name.text === 'TRADESEA_PUBLIC_RELEASE_CEILING'
      ) {
        declarations.push(declaration)
      }
    }
  }

  return declarations
}

function exportedAccountLinkInstallCeilingDeclarations(installPolicySource) {
  const sourceFile = ts.createSourceFile(
    DEFAULT_ACCOUNT_LINK_INSTALL_POLICY_PATH,
    installPolicySource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const declarations = []

  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue
    const exported = statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    )
    const constant =
      (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
    if (!exported || !constant) continue

    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name)
        && declaration.name.text ===
          'ACCOUNT_LINK_IDENTITY_INSTALL_CEILING'
      ) {
        declarations.push(declaration)
      }
    }
  }

  return declarations
}

function unwrapExpression(node) {
  let current = node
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

function isIdentifierNamed(node, name) {
  return ts.isIdentifier(unwrapExpression(node))
    && unwrapExpression(node).text === name
}

function isStringLiteralNamed(node, value) {
  const unwrapped = unwrapExpression(node)
  return (
    (
      ts.isStringLiteral(unwrapped)
      || ts.isNoSubstitutionTemplateLiteral(unwrapped)
    )
    && unwrapped.text === value
  )
}

function isExactAccountLinkInstallGate(expression) {
  const gate = unwrapExpression(expression)
  if (
    !ts.isBinaryExpression(gate)
    || gate.operatorToken.kind
      !== ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    return false
  }

  const markerCheck = unwrapExpression(gate.left)
  if (
    !ts.isPrefixUnaryExpression(markerCheck)
    || markerCheck.operator !== ts.SyntaxKind.ExclamationToken
    || !isIdentifierNamed(
      markerCheck.operand,
      'identityFoundationMarkerPresent',
    )
  ) {
    return false
  }

  const policyCheck = unwrapExpression(gate.right)
  return (
    ts.isBinaryExpression(policyCheck)
    && policyCheck.operatorToken.kind
      === ts.SyntaxKind.EqualsEqualsEqualsToken
    && isIdentifierNamed(
      policyCheck.left,
      'ACCOUNT_LINK_IDENTITY_INSTALL_CEILING',
    )
    && isStringLiteralNamed(
      policyCheck.right,
      'maintenance_approved',
    )
  )
}

function isDescendantOf(node, possibleAncestor) {
  let current = node
  while (current) {
    if (current === possibleAncestor) return true
    current = current.parent
  }
  return false
}

function enclosingExactInstallGate(call) {
  let current = call.parent
  while (current) {
    if (
      ts.isIfStatement(current)
      && isExactAccountLinkInstallGate(current.expression)
      && isDescendantOf(call, current.thenStatement)
    ) {
      return current
    }
    current = current.parent
  }
  return null
}

function isImportIdentifier(node) {
  return (
    ts.isImportSpecifier(node.parent)
    || ts.isImportClause(node.parent)
    || ts.isNamespaceImport(node.parent)
  )
}

function accountLinkConsumerTopologyErrors(accountLinkDbSource) {
  if (typeof accountLinkDbSource !== 'string') {
    return [
      'Account-link identity database consumer source must be readable text.',
    ]
  }

  const sourceFile = ts.createSourceFile(
    DEFAULT_ACCOUNT_LINK_DB_PATH,
    accountLinkDbSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const installerDeclarations = []
  const directInstallerCalls = []
  const installerRuntimeReferences = []
  const schemaSqlExecutions = []
  const schemaSqlRuntimeReferences = []
  const installPolicyRuntimeReferences = []

  function visit(node) {
    if (
      ts.isFunctionDeclaration(node)
      && node.name?.text ===
        'runAccountLinkIdentitySchemaMigrationOnce'
    ) {
      installerDeclarations.push(node)
    }

    if (
      ts.isIdentifier(node)
      && !isImportIdentifier(node)
    ) {
      if (
        node.text === 'runAccountLinkIdentitySchemaMigrationOnce'
        && !(
          ts.isFunctionDeclaration(node.parent)
          && node.parent.name === node
        )
      ) {
        installerRuntimeReferences.push(node)
      }
      if (node.text === 'ACCOUNT_LINK_IDENTITY_SCHEMA_SQL') {
        schemaSqlRuntimeReferences.push(node)
      }
      if (
        node.text === 'ACCOUNT_LINK_IDENTITY_INSTALL_CEILING'
      ) {
        installPolicyRuntimeReferences.push(node)
      }
    }

    if (ts.isCallExpression(node)) {
      if (
        isIdentifierNamed(
          node.expression,
          'runAccountLinkIdentitySchemaMigrationOnce',
        )
      ) {
        directInstallerCalls.push(node)
      }
      if (
        node.arguments.some((argument) =>
          isIdentifierNamed(
            argument,
            'ACCOUNT_LINK_IDENTITY_SCHEMA_SQL',
          ))
      ) {
        schemaSqlExecutions.push(node)
      }
    }

    ts.forEachChild(node, visit)
  }
  visit(sourceFile)

  const errors = []
  if (installerDeclarations.length !== 1) {
    errors.push(
      'Account-link identity installer must have exactly one local declaration.',
    )
  } else if (
    installerDeclarations[0].modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    )
  ) {
    errors.push(
      'Account-link identity installer must remain unexported.',
    )
  }

  if (
    directInstallerCalls.length !== 1
    || installerRuntimeReferences.length !== 1
    || installerRuntimeReferences[0]
      !== directInstallerCalls[0]?.expression
  ) {
    errors.push(
      'Account-link identity installer must have exactly one direct callsite and no aliases.',
    )
  } else if (!enclosingExactInstallGate(directInstallerCalls[0])) {
    errors.push(
      'Account-link identity installer call must remain inside the exact absent-marker and maintenance-approved source gate.',
    )
  }

  if (
    schemaSqlExecutions.length !== 1
    || schemaSqlRuntimeReferences.length !== 1
    || !installerDeclarations[0]
    || !isDescendantOf(
      schemaSqlExecutions[0],
      installerDeclarations[0],
    )
  ) {
    errors.push(
      'Account-link identity schema SQL must execute exactly once and only inside the gated installer.',
    )
  }

  if (
    installPolicyRuntimeReferences.length !== 1
    || !directInstallerCalls[0]
    || !enclosingExactInstallGate(directInstallerCalls[0])
    || !isDescendantOf(
      installPolicyRuntimeReferences[0],
      enclosingExactInstallGate(directInstallerCalls[0]).expression,
    )
  ) {
    errors.push(
      'Account-link identity install ceiling must have exactly one runtime consumer in the exact installer gate.',
    )
  }

  return errors
}

function staticObjectLiteral(sourceFile, declarationName) {
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name)
        && declaration.name.text === declarationName
        && declaration.initializer
        && ts.isObjectLiteralExpression(
          unwrapExpression(declaration.initializer),
        )
      ) {
        return unwrapExpression(declaration.initializer)
      }
    }
  }
  return null
}

function staticPropertyName(property) {
  if (
    ts.isIdentifier(property.name)
    || ts.isStringLiteral(property.name)
  ) {
    return property.name.text
  }
  return null
}

function createStaticStringResolver(
  sourceFile,
  externalValues = new Map(),
) {
  const initializers = new Map()
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name)
        && declaration.initializer
      ) {
        initializers.set(
          declaration.name.text,
          declaration.initializer,
        )
      }
    }
  }

  function resolve(node, resolving = new Set()) {
    const expression = unwrapExpression(node)
    if (
      ts.isStringLiteral(expression)
      || ts.isNoSubstitutionTemplateLiteral(expression)
    ) {
      return expression.text
    }
    if (
      ts.isBinaryExpression(expression)
      && expression.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = resolve(expression.left, resolving)
      const right = resolve(expression.right, resolving)
      return left == null || right == null ? null : left + right
    }
    if (ts.isTemplateExpression(expression)) {
      let value = expression.head.text
      for (const span of expression.templateSpans) {
        const replacement = resolve(span.expression, resolving)
        if (replacement == null) return null
        value += replacement
        value += span.literal.text
      }
      return value
    }
    if (ts.isIdentifier(expression)) {
      if (externalValues.has(expression.text)) {
        return externalValues.get(expression.text)
      }
      if (resolving.has(expression.text)) return null
      const initializer = initializers.get(expression.text)
      if (!initializer) return null
      const nextResolving = new Set(resolving)
      nextResolving.add(expression.text)
      return resolve(initializer, nextResolving)
    }
    if (
      ts.isCallExpression(expression)
      && expression.arguments.length === 0
      && ts.isPropertyAccessExpression(expression.expression)
      && expression.expression.name.text === 'trim'
    ) {
      const value = resolve(
        expression.expression.expression,
        resolving,
      )
      return value == null ? null : value.trim()
    }
    return null
  }

  return {
    declaration(name) {
      const initializer = initializers.get(name)
      return initializer ? resolve(initializer) : null
    },
    expression(node) {
      return resolve(node)
    },
  }
}

function rehearsalQueryBoundaryErrors(
  observerSource,
  snapshotSource,
  accountLinkSchemaSource,
) {
  const errors = []
  const observerSha256 = createHash('sha256')
    .update(observerSource)
    .digest('hex')
  const snapshotSha256 = createHash('sha256')
    .update(snapshotSource)
    .digest('hex')
  const schemaSha256 = createHash('sha256')
    .update(accountLinkSchemaSource)
    .digest('hex')
  if (
    observerSha256
      !== EXPECTED_ACCOUNT_LINK_REHEARSAL_SOURCE_SHA256.observer
    || snapshotSha256
      !== EXPECTED_ACCOUNT_LINK_REHEARSAL_SOURCE_SHA256.snapshot
    || schemaSha256
      !== EXPECTED_ACCOUNT_LINK_REHEARSAL_SOURCE_SHA256.schema
  ) {
    errors.push(
      'Account-link rehearsal observer, snapshot, and imported schema sources must match their exact reviewed SHA-256 fingerprints.',
    )
  }
  const observerFile = ts.createSourceFile(
    DEFAULT_ACCOUNT_LINK_REHEARSAL_OBSERVER_PATH,
    observerSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const snapshotFile = ts.createSourceFile(
    DEFAULT_ACCOUNT_LINK_REHEARSAL_SNAPSHOT_PATH,
    snapshotSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const schemaFile = ts.createSourceFile(
    DEFAULT_ACCOUNT_LINK_SCHEMA_PATH,
    accountLinkSchemaSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  if (
    observerFile.parseDiagnostics.length > 0
    || snapshotFile.parseDiagnostics.length > 0
    || schemaFile.parseDiagnostics.length > 0
  ) {
    return [
      'Account-link rehearsal query boundary sources must parse as TypeScript.',
    ]
  }

  const imports = sourceFile => sourceFile.statements
    .filter(ts.isImportDeclaration)
    .map((statement) => {
      const moduleSpecifier = ts.isStringLiteral(
        statement.moduleSpecifier,
      )
        ? statement.moduleSpecifier.text
        : '<non-literal>'
      const clause = statement.importClause
      if (!clause) return `${moduleSpecifier}|side-effect`
      const defaultBinding = clause.name?.text ?? '-'
      let bindings = ['-']
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          bindings = [
            `namespace:*:${clause.namedBindings.name.text}`,
          ]
        } else {
          bindings = clause.namedBindings.elements
            .map((element) => {
              const importedName =
                element.propertyName?.text ?? element.name.text
              return [
                element.isTypeOnly ? 'type' : 'value',
                importedName,
                element.name.text,
              ].join(':')
            })
            .sort()
        }
      }
      return [
        moduleSpecifier,
        clause.isTypeOnly ? 'type' : 'value',
        `default:${defaultBinding}`,
        `bindings:${bindings.join(',')}`,
      ].join('|')
    })
    .sort()
  const expectedImport = (
    moduleSpecifier,
    {
      defaultBinding = '-',
      bindings = ['-'],
      typeOnly = false,
    } = {},
  ) => [
    moduleSpecifier,
    typeOnly ? 'type' : 'value',
    `default:${defaultBinding}`,
    `bindings:${[...bindings].sort().join(',')}`,
  ].join('|')
  const expectedObserverImports = [
    expectedImport('node:child_process', {
      bindings: ['value:spawnSync:spawnSync'],
    }),
    expectedImport('node:crypto', {
      bindings: ['value:createHash:createHash'],
    }),
    expectedImport('node:fs', {
      bindings: ['value:readFileSync:readFileSync'],
    }),
    expectedImport('node:path', {
      defaultBinding: 'path',
    }),
    expectedImport('node:url', {
      bindings: ['value:pathToFileURL:pathToFileURL'],
    }),
    expectedImport('pg', {
      bindings: ['value:Pool:Pool'],
    }),
    expectedImport('./verify-coming-soon-posture.mjs', {
      bindings: [
        'value:TRADESEA_REPOSITORY_ROOT:TRADESEA_REPOSITORY_ROOT',
        'value:verifyCheckedInComingSoonPosture:verifyCheckedInComingSoonPosture',
      ],
    }),
    expectedImport('./account-link-identity-rehearsal-snapshot', {
      bindings: [
        'type:AccountLinkIdentityRehearsalPhase:AccountLinkIdentityRehearsalPhase',
        'type:AccountLinkIdentityRehearsalSnapshot:AccountLinkIdentityRehearsalSnapshot',
        'type:AccountLinkIdentityRehearsalSource:AccountLinkIdentityRehearsalSource',
        'value:ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS:ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS',
        'value:accountLinkIdentityRehearsalSourceFingerprint:accountLinkIdentityRehearsalSourceFingerprint',
        'value:captureAccountLinkIdentityRehearsalSnapshot:captureAccountLinkIdentityRehearsalSnapshot',
        'value:compareAccountLinkIdentityRehearsalSnapshots:compareAccountLinkIdentityRehearsalSnapshots',
        'value:validateAccountLinkIdentityPostflightSnapshot:validateAccountLinkIdentityPostflightSnapshot',
        'value:validateAccountLinkIdentityPreflightSnapshot:validateAccountLinkIdentityPreflightSnapshot',
      ],
    }),
  ].sort()
  const expectedSnapshotImports = [
    expectedImport('node:crypto', {
      bindings: ['value:createHash:createHash'],
    }),
    expectedImport('../../src/lib/account-link-generation-schema', {
      bindings: [
        'value:ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL:ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL',
        'value:ACCOUNT_LINK_IDENTITY_MIGRATION_KEY:ACCOUNT_LINK_IDENTITY_MIGRATION_KEY',
        'value:ACCOUNT_LINK_IDENTITY_OBJECT_NAMES:ACCOUNT_LINK_IDENTITY_OBJECT_NAMES',
        'value:APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL:APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL',
      ],
    }),
  ].sort()
  if (
    !equalStringArrays(imports(observerFile), expectedObserverImports)
    || !equalStringArrays(imports(snapshotFile), expectedSnapshotImports)
  ) {
    errors.push(
      'Account-link rehearsal scripts must retain the exact reviewed import graph.',
    )
  }

  const canonicalTopLevelFunction = (
    sourceFile,
    functionName,
  ) => {
    const declarations = sourceFile.statements.filter(
      statement =>
        ts.isFunctionDeclaration(statement)
        && statement.name?.text === functionName,
    )
    if (declarations.length !== 1) return null
    return ts.createPrinter({
      newLine: ts.NewLineKind.LineFeed,
      removeComments: true,
    }).printNode(
      ts.EmitHint.Unspecified,
      ts.getSynthesizedDeepClone(declarations[0]),
      sourceFile,
    )
  }
  const expectedCanonicalFunction = (
    functionName,
    source,
  ) => {
    const expectedFile = ts.createSourceFile(
      `<expected-${functionName}>`,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    )
    return canonicalTopLevelFunction(expectedFile, functionName)
  }
  const exactSourceIdentityFunctions = [
    [
      'runGit',
      `
        function runGit(args: string[]): string {
          const result = spawnSync('git', args, {
            cwd: TRADESEA_REPOSITORY_ROOT,
            encoding: 'utf8',
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          if (result.status !== 0) {
            blocked('unable to establish checked-out source identity')
          }
          return result.stdout.trim()
        }
      `,
    ],
    [
      'assertRepositoryRoot',
      `
        function assertRepositoryRoot(): void {
          const gitTopLevel = runGit(['rev-parse', '--show-toplevel'])
          if (path.resolve(gitTopLevel) !== TRADESEA_REPOSITORY_ROOT) {
            blocked(
              'observer module root is not the checked-out Git repository',
            )
          }
        }
      `,
    ],
    [
      'sha256File',
      `
        function sha256File(relativePath: string): string {
          const bytes = readFileSync(
            path.resolve(
              TRADESEA_REPOSITORY_ROOT,
              relativePath,
            ),
          )
          return createHash('sha256').update(bytes).digest('hex')
        }
      `,
    ],
    [
      'resolveAccountLinkIdentityRehearsalSource',
      `
        export function resolveAccountLinkIdentityRehearsalSource(
          expectedSourceSha: string,
        ): AccountLinkIdentityRehearsalSource {
          const postureErrors = verifyCheckedInComingSoonPosture()
          if (postureErrors.length > 0) {
            blocked(\`checked-in posture failed: \${postureErrors.join('; ')}\`)
          }

          assertRepositoryRoot()
          const commitSha = runGit(['rev-parse', 'HEAD'])
          const treeSha = runGit(['rev-parse', 'HEAD^{tree}'])
          const dirty = runGit([
            'status',
            '--porcelain=v1',
            '--untracked-files=normal',
          ])
          if (commitSha !== expectedSourceSha) {
            blocked(
              'checked-out commit does not match --expected-source-sha',
            )
          }
          if (!SHA1_PATTERN.test(commitSha) || !SHA1_PATTERN.test(treeSha)) {
            blocked(
              'checked-out commit or tree SHA is malformed',
            )
          }
          if (dirty.length !== 0) {
            blocked(
              'observer worktree must be completely clean',
            )
          }

          return {
            commitSha,
            treeSha,
            clean: true,
            comingSoonVerified: true,
            publicCeiling: 'coming_soon',
            permitPosture: 'coming_soon',
            permitCount: 0,
            installCeiling: 'disabled',
            sourceDigestsSha256: Object.fromEntries(
              ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS.map(
                relativePath => [
                  relativePath,
                  sha256File(relativePath),
                ],
              ),
            ),
          }
        }
      `,
    ],
  ]
  const mismatchedSourceIdentityFunctions =
    exactSourceIdentityFunctions
      .filter(
        ([functionName, expectedSource]) =>
          canonicalTopLevelFunction(observerFile, functionName)
          !== expectedCanonicalFunction(
            functionName,
            expectedSource,
          ),
      )
      .map(([functionName]) => functionName)
  if (mismatchedSourceIdentityFunctions.length > 0) {
    errors.push(
      'Account-link rehearsal source identity functions must match the exact reviewed implementation: '
        + mismatchedSourceIdentityFunctions.join(', ')
        + '.',
    )
  }

  const queryReferences = []
  const dynamicImports = []
  const unsafeRuntimeLoaders = []
  const unsafeClientReferences = []
  const spawnSyncCalls = []
  const unsafeSpawnSyncReferences = []
  const runGitCalls = []
  const unsafeRunGitReferences = []
  const sourceResolverCalls = []
  const unsafeSourceResolverReferences = []
  const observerDatabaseReferences = []
  const poolConstructions = []
  const unsafePoolReferences = []
  function staticStringValue(node) {
    const expression = unwrapExpression(node)
    if (
      ts.isStringLiteral(expression)
      || ts.isNoSubstitutionTemplateLiteral(expression)
    ) {
      return expression.text
    }
    if (
      ts.isBinaryExpression(expression)
      && expression.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = staticStringValue(expression.left)
      const right = staticStringValue(expression.right)
      return left == null || right == null ? null : left + right
    }
    return null
  }
  function transparentExpression(node) {
    let current = node
    while (
      current.parent
      && (
        ts.isParenthesizedExpression(current.parent)
        || ts.isAsExpression(current.parent)
        || ts.isSatisfiesExpression(current.parent)
        || ts.isNonNullExpression(current.parent)
      )
      && current.parent.expression === current
    ) {
      current = current.parent
    }
    return current
  }
  function isDirectDeclarationName(node) {
    const parent = node.parent
    return (
      (
        ts.isParameter(parent)
        || ts.isVariableDeclaration(parent)
        || ts.isFunctionDeclaration(parent)
      )
      && parent.name === node
    )
  }
  function visit(sourceLabel, node) {
    if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      dynamicImports.push(sourceLabel)
    }
    if (
      ts.isIdentifier(node)
      && (
        node.text === 'eval'
        || node.text === 'Function'
        || node.text === 'Reflect'
      )
      && !isImportIdentifier(node)
      && !isDirectDeclarationName(node)
    ) {
      unsafeRuntimeLoaders.push(sourceLabel)
    }
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'require'
    ) {
      unsafeRuntimeLoaders.push(sourceLabel)
    }
    if (
      ts.isPropertyAccessExpression(node)
      && ts.isIdentifier(unwrapExpression(node.expression))
      && unwrapExpression(node.expression).text === 'process'
      && (
        node.name.text === 'binding'
        || node.name.text === 'dlopen'
        || node.name.text === 'getBuiltinModule'
        || node.name.text === 'mainModule'
      )
    ) {
      unsafeRuntimeLoaders.push(sourceLabel)
    }
    if (
      ts.isPropertyAccessExpression(node)
      && node.name.text === 'query'
    ) {
      const expression = unwrapExpression(node.expression)
      const call = node.parent
      const argument =
        ts.isCallExpression(call) && call.expression === node
          ? call.arguments[0]
            ? unwrapExpression(call.arguments[0])
            : null
          : null
      let queryId = null
      if (
        ts.isIdentifier(expression)
        && expression.text === 'client'
        && argument
        && ts.isPropertyAccessExpression(argument)
        && ts.isIdentifier(argument.expression)
      ) {
        queryId = `${argument.expression.text}.${argument.name.text}`
      }
      queryReferences.push({ sourceLabel, queryId })
    }
    if (
      ts.isElementAccessExpression(node)
      && (
        staticStringValue(node.argumentExpression) === 'query'
        || (
          ts.isIdentifier(unwrapExpression(node.expression))
          && (
            unwrapExpression(node.expression).text === 'client'
            || unwrapExpression(node.expression).text === 'pool'
          )
        )
      )
    ) {
      queryReferences.push({ sourceLabel, queryId: null })
    }
    if (
      ts.isBindingElement(node)
      && (
        (
          ts.isIdentifier(node.name)
          && node.name.text === 'query'
        )
        || (
          node.propertyName
          && (
            ts.isIdentifier(node.propertyName)
            || ts.isStringLiteral(node.propertyName)
          )
          && node.propertyName.text === 'query'
        )
      )
    ) {
      queryReferences.push({ sourceLabel, queryId: null })
    }
    if (
      sourceLabel === 'snapshot'
      && ts.isIdentifier(node)
      && node.text === 'client'
      && !isDirectDeclarationName(node)
    ) {
      const expression = transparentExpression(node)
      const parent = expression.parent
      if (
        !(
          ts.isPropertyAccessExpression(parent)
          && parent.expression === expression
          && parent.name.text === 'query'
        )
      ) {
        unsafeClientReferences.push(node)
      }
    }
    if (
      sourceLabel === 'observer'
      && ts.isIdentifier(node)
      && (
        node.text === 'pool'
        || node.text === 'client'
      )
      && !isDirectDeclarationName(node)
    ) {
      const expression = transparentExpression(node)
      const parent = expression.parent
      let reference = '<unsafe>'
      if (
        ts.isPropertyAccessExpression(parent)
        && parent.expression === expression
        && ts.isCallExpression(parent.parent)
        && parent.parent.expression === parent
      ) {
        const call = parent.parent
        if (
          node.text === 'pool'
          && parent.name.text === 'connect'
          && call.arguments.length === 0
        ) {
          reference = 'pool.connect'
        } else if (
          node.text === 'pool'
          && parent.name.text === 'end'
          && call.arguments.length === 0
        ) {
          reference = 'pool.end'
        } else if (
          node.text === 'client'
          && parent.name.text === 'release'
          && call.arguments.length === 1
          && call.arguments[0].kind === ts.SyntaxKind.TrueKeyword
        ) {
          reference = 'client.release'
        }
      } else if (
        node.text === 'client'
        && ts.isCallExpression(parent)
        && ts.isIdentifier(parent.expression)
        && parent.expression.text
          === 'captureAccountLinkIdentityRehearsalSnapshot'
        && parent.arguments[0] === expression
      ) {
        reference = 'capture(client)'
      }
      observerDatabaseReferences.push(reference)
    }
    if (
      sourceLabel === 'observer'
      && ts.isIdentifier(node)
      && node.text === 'Pool'
      && !isImportIdentifier(node)
    ) {
      if (
        ts.isNewExpression(node.parent)
        && node.parent.expression === node
      ) {
        poolConstructions.push(node.parent)
      } else {
        unsafePoolReferences.push(node)
      }
    }
    if (
      sourceLabel === 'observer'
      && ts.isIdentifier(node)
      && node.text === 'spawnSync'
      && !isImportIdentifier(node)
    ) {
      if (
        ts.isCallExpression(node.parent)
        && node.parent.expression === node
      ) {
        spawnSyncCalls.push(node.parent)
      } else {
        unsafeSpawnSyncReferences.push(node)
      }
    }
    if (
      sourceLabel === 'observer'
      && ts.isIdentifier(node)
      && node.text === 'runGit'
      && !(
        ts.isFunctionDeclaration(node.parent)
        && node.parent.name === node
      )
    ) {
      if (
        ts.isCallExpression(node.parent)
        && node.parent.expression === node
      ) {
        runGitCalls.push(node.parent)
      } else {
        unsafeRunGitReferences.push(node)
      }
    }
    if (
      sourceLabel === 'observer'
      && ts.isIdentifier(node)
      && node.text === 'resolveAccountLinkIdentityRehearsalSource'
      && !(
        ts.isFunctionDeclaration(node.parent)
        && node.parent.name === node
      )
    ) {
      if (
        ts.isCallExpression(node.parent)
        && node.parent.expression === node
      ) {
        sourceResolverCalls.push(node.parent)
      } else {
        unsafeSourceResolverReferences.push(node)
      }
    }
    ts.forEachChild(node, child => visit(sourceLabel, child))
  }
  visit('observer', observerFile)
  visit('snapshot', snapshotFile)

  const expectedQueryCalls = [
    'CONTROL_SQL.begin',
    'CONTROL_SQL.setSearchPath',
    'CONTROL_SQL.setStatementTimeout',
    'CONTROL_SQL.setLockTimeout',
    'CONTROL_SQL.setIdleTimeout',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.target',
    'CONTROL_SQL.commit',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.appSchemaCatalogAssertions',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.marker',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.footprint',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.data',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.operations',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.identityCatalogAssertions',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.epochs',
    'CONTROL_SQL.commit',
    'CONTROL_SQL.rollback',
  ]
  const poolOptions = poolConstructions[0]?.arguments?.[0]
    ? unwrapExpression(poolConstructions[0].arguments[0])
    : null
  const poolProperties =
    poolOptions && ts.isObjectLiteralExpression(poolOptions)
      ? poolOptions.properties
      : []
  const maxPoolProperty = poolProperties[1]
  const applicationNamePoolProperty = poolProperties[2]
  const timeoutPoolProperty = poolProperties[3]
  const exactPoolOptions = (
    poolProperties.length === 4
    && ts.isShorthandPropertyAssignment(poolProperties[0])
    && poolProperties[0].name.text === 'connectionString'
    && ts.isPropertyAssignment(maxPoolProperty)
    && staticPropertyName(maxPoolProperty) === 'max'
    && ts.isNumericLiteral(
      unwrapExpression(maxPoolProperty.initializer),
    )
    && Number(unwrapExpression(maxPoolProperty.initializer).text) === 1
    && ts.isPropertyAssignment(applicationNamePoolProperty)
    && staticPropertyName(applicationNamePoolProperty)
      === 'application_name'
    && isStringLiteralNamed(
      applicationNamePoolProperty.initializer,
      'account_link_identity_rehearsal_observer',
    )
    && ts.isPropertyAssignment(timeoutPoolProperty)
    && staticPropertyName(timeoutPoolProperty)
      === 'connectionTimeoutMillis'
    && ts.isNumericLiteral(
      unwrapExpression(timeoutPoolProperty.initializer),
    )
    && Number(
      unwrapExpression(timeoutPoolProperty.initializer).text,
    ) === 10_000
  )
  if (
    dynamicImports.length > 0
    || unsafeRuntimeLoaders.length > 0
    || unsafeClientReferences.length > 0
    || queryReferences.some(call =>
      call.sourceLabel !== 'snapshot' || call.queryId == null)
    || !equalStringArrays(
      queryReferences.map(call => call.queryId),
      expectedQueryCalls,
    )
  ) {
    errors.push(
      'Account-link rehearsal database calls must match the exact sealed read-only query sequence.',
    )
  }
  if (
    !equalStringArrays(
      observerDatabaseReferences,
      [
        'pool.connect',
        'capture(client)',
        'client.release',
        'pool.end',
      ],
    )
    || poolConstructions.length !== 1
    || unsafePoolReferences.length > 0
    || poolConstructions[0]?.arguments?.length !== 1
    || !exactPoolOptions
  ) {
    errors.push(
      'Account-link rehearsal observer must retain the exact reviewed Pool/client lifecycle.',
    )
  }
  const spawnSyncCall = spawnSyncCalls[0]
  if (
    spawnSyncCalls.length !== 1
    || unsafeSpawnSyncReferences.length > 0
    || !spawnSyncCall
    || spawnSyncCall.arguments.length !== 3
    || !isStringLiteralNamed(spawnSyncCall.arguments[0], 'git')
    || !isIdentifierNamed(spawnSyncCall.arguments[1], 'args')
    || !ts.isObjectLiteralExpression(
      unwrapExpression(spawnSyncCall.arguments[2]),
    )
  ) {
    errors.push(
      'Account-link rehearsal source identity may invoke only the exact reviewed git subprocess.',
    )
  }
  const runGitArguments = runGitCalls.map(call => {
    if (
      call.arguments.length !== 1
      || !ts.isArrayLiteralExpression(
        unwrapExpression(call.arguments[0]),
      )
    ) {
      return '<unsafe>'
    }
    const array = unwrapExpression(call.arguments[0])
    const values = array.elements.map(element => {
      const unwrapped = unwrapExpression(element)
      return (
        ts.isStringLiteral(unwrapped)
        || ts.isNoSubstitutionTemplateLiteral(unwrapped)
      )
        ? unwrapped.text
        : '<unsafe>'
    })
    return values.join('\u0000')
  })
  if (
    unsafeRunGitReferences.length > 0
    || !equalStringArrays(
      runGitArguments,
      [
        [
          'rev-parse',
          '--show-toplevel',
        ].join('\u0000'),
        ['rev-parse', 'HEAD'].join('\u0000'),
        ['rev-parse', 'HEAD^{tree}'].join('\u0000'),
        [
          'status',
          '--porcelain=v1',
          '--untracked-files=normal',
        ].join('\u0000'),
      ],
    )
  ) {
    errors.push(
      'Account-link rehearsal source identity must retain the exact reviewed git commands.',
    )
  }
  if (
    unsafeSourceResolverReferences.length > 0
    || sourceResolverCalls.length !== 1
    || sourceResolverCalls[0].arguments.length !== 1
    || !(
      ts.isPropertyAccessExpression(
        unwrapExpression(sourceResolverCalls[0].arguments[0]),
      )
      && isIdentifierNamed(
        unwrapExpression(
          sourceResolverCalls[0].arguments[0],
        ).expression,
        'options',
      )
      && unwrapExpression(
        sourceResolverCalls[0].arguments[0],
      ).name.text === 'expectedSourceSha'
    )
  ) {
    errors.push(
      'Account-link rehearsal observer must use exactly one reviewed source resolver.',
    )
  }

  const control = staticObjectLiteral(snapshotFile, 'CONTROL_SQL')
  const registry = staticObjectLiteral(
    snapshotFile,
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES',
  )
  const expectedControlKeys = [
    'begin',
    'setSearchPath',
    'setStatementTimeout',
    'setLockTimeout',
    'setIdleTimeout',
    'commit',
    'rollback',
  ]
  const expectedRegistryKeys = [
    'appSchemaCatalogAssertions',
    'identityCatalogAssertions',
    'target',
    'marker',
    'footprint',
    'data',
    'operations',
    'epochs',
  ]
  const controlKeys = control?.properties.map(staticPropertyName)
  const registryKeys = registry?.properties.map(staticPropertyName)
  if (
    !control
    || !registry
    || controlKeys.some(name => name == null)
    || registryKeys.some(name => name == null)
    || !equalStringArrays(
      [...controlKeys].sort(),
      [...expectedControlKeys].sort(),
    )
    || !equalStringArrays(
      [...registryKeys].sort(),
      [...expectedRegistryKeys].sort(),
    )
  ) {
    errors.push(
      'Account-link rehearsal SQL registries must expose only the exact reviewed query IDs.',
    )
    return errors
  }

  const schemaStrings = createStaticStringResolver(schemaFile)
  const appSchemaAssertions = schemaStrings.declaration(
    'APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL',
  )
  const identityAssertions = schemaStrings.declaration(
    'ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL',
  )
  const snapshotStrings = createStaticStringResolver(
    snapshotFile,
    new Map([
      [
        'APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL',
        appSchemaAssertions,
      ],
      [
        'ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL',
        identityAssertions,
      ],
    ]),
  )
  const actualSqlDigests = {}
  for (const [registryName, objectLiteral] of [
    ['CONTROL_SQL', control],
    [
      'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES',
      registry,
    ],
  ]) {
    for (const property of objectLiteral.properties) {
      if (!ts.isPropertyAssignment(property)) continue
      const propertyName = staticPropertyName(property)
      const value = snapshotStrings.expression(
        property.initializer,
      )
      if (propertyName == null || value == null) continue
      actualSqlDigests[`${registryName}.${propertyName}`] =
        createHash('sha256').update(value).digest('hex')
    }
  }
  const expectedSqlDigests = {
    'CONTROL_SQL.begin':
      '884b307eaf68c26c0ee2c95bfebc014c633d0d00e03a5e60391e7b2efc4dcd48',
    'CONTROL_SQL.setSearchPath':
      'ffeb68261ee6f829648d48ac6eabf61c6844163514260d45000d3961282cb517',
    'CONTROL_SQL.setStatementTimeout':
      '193ef2319fdb7a066e1fb5254a7454564228553885d5692bee8837b79e873aee',
    'CONTROL_SQL.setLockTimeout':
      'e7919abcde4ac704789f51f749423dc38cacd353c98fb8c089b4c0c316e4df9c',
    'CONTROL_SQL.setIdleTimeout':
      'b592ce2dcef5a24d438e182844568944ae54500f38880859e45a0256a36e7942',
    'CONTROL_SQL.commit':
      '79663c1d3b43ceaf9ee728e501c64b57ae2e4d6cb36ff5c65eddcda1de27342f',
    'CONTROL_SQL.rollback':
      '587fa628a9fe4642ac0e22825a97e81d388af674f7251a9fb699f96901dcb710',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.appSchemaCatalogAssertions':
      'd118e080583de10876e843ca8fb6e5f88aaf1bccb86981961d876972170bf688',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.identityCatalogAssertions':
      '56229d6e8048c300204f88c39201f37f793320b3dafad776ef08cd36e70923c3',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.target':
      '6bdd903749a2a4cd6ed33b489d41ec0bd253c6851346d77b7cc7f58ce623bd90',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.marker':
      '400d0291203fcdb691e9583dcdd466dd0f37e26647e620d17223f8b742a103e5',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.footprint':
      'a9cfdd5f5837679ef8783dbb9c67958b4d58974dcfde97ac8b11729eca3193a0',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.data':
      '5b920afaccaa0618604c21602b9ec38c4016035485e0deb0f712a8682f5d87ed',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.operations':
      '26d53eb92e5899bb2be8ea3befe877f5300d132902a2c2cc1fa36428fd1ad8e0',
    'ACCOUNT_LINK_IDENTITY_REHEARSAL_READ_QUERIES.epochs':
      'c3c0b25521796233b0f586ae78949e74a840a1f69122f457a90a7ab976bfb656',
  }
  const expectedSqlDigestKeys = Object.keys(
    expectedSqlDigests,
  ).sort()
  const actualSqlDigestKeys = Object.keys(actualSqlDigests).sort()
  const mismatchedSqlDigests = expectedSqlDigestKeys.filter(
    key => actualSqlDigests[key] !== expectedSqlDigests[key],
  )
  if (
    appSchemaAssertions == null
    || identityAssertions == null
    || !equalStringArrays(
      actualSqlDigestKeys,
      expectedSqlDigestKeys,
    )
    || mismatchedSqlDigests.length > 0
  ) {
    errors.push(
      'Account-link rehearsal SQL bodies must match the exact reviewed SHA-256 fingerprints'
        + (
          mismatchedSqlDigests.length > 0
            ? `: ${mismatchedSqlDigests.join(', ')}.`
            : '.'
        ),
    )
  }

  const mutationPattern =
    /\b(?:INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|CALL|COPY|NOTIFY)\b/i
  const sequenceMutationPattern =
    /\b(?:nextval|setval|pg_advisory_lock|pg_advisory_xact_lock)\s*\(/i
  const inspectedSql = []
  for (const property of [...control.properties, ...registry.properties]) {
    if (!ts.isPropertyAssignment(property)) {
      errors.push(
        'Account-link rehearsal SQL registries must use static property assignments.',
      )
      continue
    }
    const name = staticPropertyName(property)
    const initializer = unwrapExpression(property.initializer)
    if (
      ts.isStringLiteral(initializer)
      || ts.isNoSubstitutionTemplateLiteral(initializer)
    ) {
      inspectedSql.push(initializer.text)
      continue
    }
    if (
      name === 'appSchemaCatalogAssertions'
      && isIdentifierNamed(
        initializer,
        'APP_SCHEMA_MIGRATIONS_CATALOG_ASSERTIONS_SQL',
      )
    ) {
      continue
    }
    if (
      name === 'identityCatalogAssertions'
      && isIdentifierNamed(
        initializer,
        'ACCOUNT_LINK_IDENTITY_CATALOG_ASSERTIONS_SQL',
      )
    ) {
      continue
    }
    errors.push(
      `Account-link rehearsal query ${name ?? '<unknown>'} is not a sealed static statement.`,
    )
  }
  if (
    inspectedSql.some(sql =>
      typeof sql !== 'string'
      || mutationPattern.test(
        sql.replace(/'(?:''|[^'])*'/g, "''"),
      )
      || sequenceMutationPattern.test(
        sql.replace(/'(?:''|[^'])*'/g, "''"),
      ))
  ) {
    errors.push(
      'Account-link rehearsal sealed SQL contains a database mutation.',
    )
  }

  return errors
}

function accountLinkRehearsalObserverErrors(
  observerSource,
  snapshotSource,
  accountLinkSchemaSource,
) {
  const errors = []
  if (typeof observerSource !== 'string') {
    errors.push(
      'Account-link rehearsal observer source must be readable text.',
    )
  }
  if (typeof snapshotSource !== 'string') {
    errors.push(
      'Account-link rehearsal snapshot source must be readable text.',
    )
  }
  if (typeof accountLinkSchemaSource !== 'string') {
    errors.push(
      'Account-link identity schema source must be readable text.',
    )
  }
  if (
    typeof observerSource !== 'string'
    || typeof snapshotSource !== 'string'
    || typeof accountLinkSchemaSource !== 'string'
  ) {
    return errors
  }

  const combined = `${observerSource}\n${snapshotSource}`
  const forbidden = [
    [
      /\bACCOUNT_LINK_IDENTITY_SCHEMA_SQL\b/,
      'schema SQL',
    ],
    [
      /\brunAccountLinkIdentitySchemaMigrationOnce\b/,
      'private installer',
    ],
    [
      /\binitDatabase\b/,
      'application database initializer',
    ],
    [
      /from\s+['"][^'"]*\/db['"]/,
      'application database module',
    ],
    [
      /\b(?:nextval|setval)\s*\(/i,
      'sequence mutation',
    ],
  ]
  for (const [pattern, label] of forbidden) {
    if (pattern.test(combined)) {
      errors.push(
        `Account-link rehearsal observer must not reference ${label}.`,
      )
    }
  }

  if (
    !observerSource.includes(
      "const TARGET_URL_ENV = 'ACCOUNT_LINK_IDENTITY_REHEARSAL_PG_URL'",
    )
    || /\b(?:POSTGRES_URL|DATABASE_URL)\b/.test(observerSource)
  ) {
    errors.push(
      'Account-link rehearsal observer must use only its dedicated target URL environment variable.',
    )
  }
  if (
    !snapshotSource.includes(
      "begin: 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'",
    )
    || !snapshotSource.includes(
      'await client.query(CONTROL_SQL.begin)',
    )
  ) {
    errors.push(
      'Account-link rehearsal observer must begin through the fixed read-only transaction control.',
    )
  }
  errors.push(
    ...rehearsalQueryBoundaryErrors(
      observerSource,
      snapshotSource,
      accountLinkSchemaSource,
    ),
  )

  return errors
}

export function collectComingSoonPostureErrors({
  permitConfig,
  publicFlagsSource,
  installPolicySource,
  accountLinkDbSource,
  accountLinkSchemaSource,
  accountLinkRehearsalObserverSource,
  accountLinkRehearsalSnapshotSource,
}) {
  const errors = []

  if (!isRecord(permitConfig)) {
    errors.push('TradeSea release permit config must be a JSON object.')
  } else {
    if (permitConfig.posture !== 'coming_soon') {
      errors.push(
        'TradeSea release permit posture must remain "coming_soon".',
      )
    }

    if (!Array.isArray(permitConfig.permits)) {
      errors.push('TradeSea release permits must be an array.')
    } else if (permitConfig.permits.length !== 0) {
      errors.push(
        'TradeSea release permits must remain empty while the product is Coming Soon.',
      )
    }
  }

  if (typeof publicFlagsSource !== 'string') {
    errors.push('TradeSea public flags source must be readable text.')
  } else {
    const ceilingDeclarations =
      exportedPublicCeilingDeclarations(publicFlagsSource)
    if (ceilingDeclarations.length !== 1) {
      errors.push(
        'TradeSea public release ceiling must have exactly one exported declaration.',
      )
    } else {
      const initializer = ceilingDeclarations[0].initializer
      if (
        !initializer
        || !ts.isStringLiteral(initializer)
        || initializer.text !== 'coming_soon'
      ) {
        errors.push(
          'TradeSea public release ceiling must remain the literal "coming_soon".',
        )
      }
    }
  }

  if (typeof installPolicySource !== 'string') {
    errors.push(
      'Account-link identity install policy source must be readable text.',
    )
  } else {
    const installDeclarations =
      exportedAccountLinkInstallCeilingDeclarations(installPolicySource)
    if (installDeclarations.length !== 1) {
      errors.push(
        'Account-link identity install ceiling must have exactly one exported declaration.',
      )
    } else {
      const initializer = installDeclarations[0].initializer
      if (
        !initializer
        || !ts.isStringLiteral(initializer)
        || initializer.text !== 'disabled'
      ) {
        errors.push(
          'Account-link identity install ceiling must remain the literal "disabled".',
        )
      }
    }
  }

  errors.push(
    ...accountLinkConsumerTopologyErrors(accountLinkDbSource),
  )
  errors.push(
    ...accountLinkRehearsalObserverErrors(
      accountLinkRehearsalObserverSource,
      accountLinkRehearsalSnapshotSource,
      accountLinkSchemaSource,
    ),
  )

  return errors
}

export function verifyCheckedInComingSoonPosture({
  permitConfigPath = DEFAULT_PERMIT_CONFIG_PATH,
  publicFlagsPath = DEFAULT_PUBLIC_FLAGS_PATH,
  installPolicyPath = DEFAULT_ACCOUNT_LINK_INSTALL_POLICY_PATH,
  accountLinkDbPath = DEFAULT_ACCOUNT_LINK_DB_PATH,
  accountLinkSchemaPath = DEFAULT_ACCOUNT_LINK_SCHEMA_PATH,
  accountLinkRehearsalObserverPath =
    DEFAULT_ACCOUNT_LINK_REHEARSAL_OBSERVER_PATH,
  accountLinkRehearsalSnapshotPath =
    DEFAULT_ACCOUNT_LINK_REHEARSAL_SNAPSHOT_PATH,
} = {}) {
  const permitConfig = JSON.parse(fs.readFileSync(permitConfigPath, 'utf8'))
  const publicFlagsSource = fs.readFileSync(publicFlagsPath, 'utf8')
  const installPolicySource = fs.readFileSync(installPolicyPath, 'utf8')
  const accountLinkDbSource = fs.readFileSync(accountLinkDbPath, 'utf8')
  const accountLinkSchemaSource = fs.readFileSync(
    accountLinkSchemaPath,
    'utf8',
  )
  const accountLinkRehearsalObserverSource = fs.readFileSync(
    accountLinkRehearsalObserverPath,
    'utf8',
  )
  const accountLinkRehearsalSnapshotSource = fs.readFileSync(
    accountLinkRehearsalSnapshotPath,
    'utf8',
  )
  return collectComingSoonPostureErrors({
    permitConfig,
    publicFlagsSource,
    installPolicySource,
    accountLinkDbSource,
    accountLinkSchemaSource,
    accountLinkRehearsalObserverSource,
    accountLinkRehearsalSnapshotSource,
  })
}

function runCli() {
  try {
    const errors = verifyCheckedInComingSoonPosture()
    if (errors.length > 0) {
      console.error('TradeSea Coming Soon posture verification failed:')
      for (const error of errors) console.error(`- ${error}`)
      process.exitCode = 1
      return
    }

    console.log(
      'TradeSea Coming Soon posture verified: public ceiling=coming_soon; '
      + 'permits=0; account-link identity install=disabled; '
      + 'rehearsal observer=read-only.',
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`TradeSea Coming Soon posture verification failed: ${message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  runCli()
}
