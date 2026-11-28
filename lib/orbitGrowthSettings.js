'use strict'

const path = require('path')
const { DATA_DIR, readJson, atomicWriteJson } = require('./runtime')

const SETTINGS_PATH = path.join(DATA_DIR, 'orbitGrowthSettings.json')

function createOrbitGrowthSettings({ filePath = SETTINGS_PATH, defaultEnabled = true } = {}) {
  function readState() {
    const state = readJson(filePath, null)
    return { enabled: typeof state?.enabled === 'boolean' ? state.enabled : Boolean(defaultEnabled) }
  }

  function isEnabled() {
    return readState().enabled
  }

  function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Orbit Growth enabled state must be a boolean.')
    atomicWriteJson(filePath, { enabled })
    return enabled
  }

  return { filePath, readState, isEnabled, setEnabled }
}

const orbitGrowthSettings = createOrbitGrowthSettings()

module.exports = { SETTINGS_PATH, createOrbitGrowthSettings, orbitGrowthSettings }
