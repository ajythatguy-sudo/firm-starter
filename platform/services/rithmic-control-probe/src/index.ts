import { createControlProbeServer } from './server'

function listenPort(raw: string | undefined): number {
  const port = Number(raw ?? '8080')
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer from 1 to 65535')
  }
  return port
}

const port = listenPort(process.env.PORT)
const server = createControlProbeServer()

server.listen(port, '0.0.0.0', () => {
  console.log(
    `[rithmic-control-probe] inert scaffold listening on port ${port}; vendor control source is unconfirmed`,
  )
})

let shuttingDown = false
function shutDown(signal: string): void {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[rithmic-control-probe] received ${signal}; shutting down`)
  server.close((error) => {
    if (error) {
      console.error('[rithmic-control-probe] shutdown failed')
      process.exitCode = 1
    }
  })
}

process.on('SIGINT', () => shutDown('SIGINT'))
process.on('SIGTERM', () => shutDown('SIGTERM'))
