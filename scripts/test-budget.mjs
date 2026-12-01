import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from './edition-authoring/vendor/babel-parser/babel-parser/index.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const readJson = file => JSON.parse(readFileSync(join(root, file), 'utf8'))
const { verification: { testPatterns } } = readJson('rer-project.json')
const { cap, count: recordedCount } = readJson('test-budget.json')
const files = new Set(testPatterns.flatMap(pattern => globSync(pattern, { cwd: root })))
const testMethods = new Set(['skip', 'todo', 'only'])

function countTests(file) {
  const { program } = parse(readFileSync(join(root, file), 'utf8'), { sourceType: 'module' })
  const runners = new Set(program.body
    .filter(node => node.type === 'ImportDeclaration' && node.source.value === 'node:test')
    .flatMap(node => node.specifiers)
    .filter(specifier => specifier.type === 'ImportDefaultSpecifier' || ['test', 'it'].includes(specifier.imported?.name))
    .map(specifier => specifier.local.name))

  return program.body.filter(node => {
    if (node.type !== 'ExpressionStatement' || node.expression.type !== 'CallExpression') return false
    const { callee } = node.expression
    return runners.has(callee.name) ||
      (callee.type === 'MemberExpression' && !callee.computed &&
        runners.has(callee.object.name) && testMethods.has(callee.property.name))
  }).length
}

const count = [...files].reduce((sum, file) => sum + countTests(file), 0)
console.log(`${count} Verify test registrations (cap ${cap})`)
if (count > cap || count !== recordedCount) {
  console.error(count > cap ? 'Verify test budget exceeded.' : `Update test-budget.json count from ${recordedCount} to ${count}.`)
  process.exitCode = 1
}
