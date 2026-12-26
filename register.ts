import { mkdirSync, lstatSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadProject, collect } from './src/project.ts'
const [name, file, ...rest] = process.argv.slice(2)
if (!/^local-[a-zA-Z0-9_-]{1,48}$/.test(name) || !file || rest.length)
  throw Error('Usage: node register.ts local-name /path/to/project.json')
const project = loadProject(file)
collect(project)
if (
  typeof project.spec.task !== 'string' ||
  !project.spec.task.trim() ||
  project.spec.task.length > 4000 ||
  ![0, 1].includes(project.spec.maxRepairs) ||
  ![undefined, 1, 2, 3, 4].includes(project.spec.maxCalls)
)
  throw Error('Invalid task')
const folder = '.agentweave/projects'
mkdirSync(folder, { recursive: true })
if (!lstatSync(folder).isDirectory()) throw Error('unsafe folder')
const { task, maxRepairs, maxCalls } = project.spec
writeFileSync(
  join(folder, name + '.json'),
  JSON.stringify(
    { ...project, spec: { task, maxRepairs, maxCalls, requireApproval: true, routes: {} } },
    null,
    2
  ),
  { flag: 'wx' }
)
console.log('Registered for DSH: /weave run ' + name)
