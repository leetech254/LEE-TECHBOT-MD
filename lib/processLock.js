'use strict'

const fs = require('fs')
const path = require('path')

function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

function processMatchesLock(marker) {
  const pid = Number(marker?.pid)
  if (!pidIsAlive(pid)) return false
  try {
    const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
    const entryPoint = String(marker.entryPoint || '')
    if (entryPoint) {
      const cwd = marker.cwd || '/'
      const expected = path.resolve(cwd, entryPoint)
      return args.slice(1).some((arg) => path.resolve(cwd, arg) === expected)
    }
    // Older lock files did not record an entry point. Only preserve them when
    // the live process command line clearly identifies this bot's entry point.
    return args.slice(1).some((arg) => /(?:^|\/)(?:index\.js|start-with-session-recovery\.js)$/.test(arg))
  } catch (_) {
    // If the process is live but /proc is unavailable, fail closed rather than
    // risk starting a second bot against the same WhatsApp auth directory.
    return true
  }
}

function acquireProcessLock(authDir) {
  const directory = path.resolve(authDir)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const lockPath = path.join(directory, '.lee-techbot-process.lock')
  const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), host: require('os').hostname(), cwd: process.cwd(), entryPoint: process.argv[1] ? path.resolve(process.argv[1]) : '' })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600)
      fs.writeFileSync(fd, payload)
      let released = false
      const release = () => {
        if (released) return
        released = true
        try { fs.closeSync(fd) } catch (_) {}
        try {
          const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
          if (Number(current.pid) === process.pid) fs.rmSync(lockPath, { force: true })
        } catch (_) { fs.rmSync(lockPath, { force: true }) }
      }
      return { lockPath, release }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try {
        const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
        if (processMatchesLock(current)) {
          const conflict = new Error(`Another LEE TECH BOT process (PID ${current.pid}) is already using ${directory}.`)
          conflict.code = 'AUTH_DIR_IN_USE'
          throw conflict
        }
      } catch (readError) {
        if (readError.code === 'AUTH_DIR_IN_USE') throw readError
      }
      try { fs.rmSync(lockPath, { force: true }) } catch (_) {}
    }
  }
  const error = new Error(`Could not acquire the auth directory lock: ${lockPath}`)
  error.code = 'AUTH_DIR_LOCK_FAILED'
  throw error
}

module.exports = { acquireProcessLock, pidIsAlive, processMatchesLock }
