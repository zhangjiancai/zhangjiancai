#!/usr/bin/env node
/**
 * Build the portable Windows application: dist/Lingxi-win32-x64/Lingxi.exe
 *
 * It reuses the Electron runtime already installed in node_modules (and its
 * local download cache), so packaging never needs to download Electron again.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { packager } from '@electron/packager'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const electronVersion = pkg.devDependencies.electron.replace(/^[~^]/, '')

function findElectronZipDir() {
  if (process.env.LINGXI_ELECTRON_ZIP_DIR) return process.env.LINGXI_ELECTRON_ZIP_DIR
  const localCache = path.join(ROOT, '.cache', 'electron')
  const cacheRoot = path.join(os.homedir(), 'AppData', 'Local', 'electron', 'Cache')
  const wanted = `electron-v${electronVersion}-win32-x64.zip`
  const found = []
  const walk = (dir, depth = 0) => {
    if (!fs.existsSync(dir) || depth > 3) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full, depth + 1)
      else if (entry.name === wanted) found.push(full)
    }
  }
  walk(cacheRoot)
  fs.mkdirSync(localCache, { recursive: true })
  const target = path.join(localCache, wanted)
  if (found.length && !fs.existsSync(target)) {
    fs.copyFileSync(found[0], target)
  }
  if (!fs.existsSync(target)) {
    throw new Error(`Electron runtime zip not found (${wanted}). Run: node node_modules/electron/install.js`)
  }
  return localCache
}

const outDir = path.join(ROOT, 'dist')
fs.mkdirSync(outDir, { recursive: true })

const ignoredPaths = [
  /^\/node_modules\/electron($|\/)/,
  /^\/node_modules\/@electron\/packager($|\/)/,
  /^\/node_modules\/\.cache($|\/)/,
  /^\/\.cache($|\/)/,
  /^\/\.tmp($|\/)/,
  /^\/src\/renderer\/\.preview($|\/)/,
  /^\/scripts($|\/)/,
  /^\/src\/renderer\/\.preview$/,
  /^\/tests($|\/)/,
  /^\/docs($|\/)/,
  /^\/logs($|\/)/,
  /^\/dist($|\/)/,
  /^\/release($|\/)/,
  /^\/\.state($|\/)/,
  /^\/\.git($|\/)/,
  /^\/tmp($|\/)/,
  /^\/install\.log$/,
  /^\/electron-install\.log$/,
  /^\/package-lock\.json$/,
  /^\/node_modules\/\.bin($|\/)/,
  /\/node_gyp_bins($|\/)/,
  /\.o(bj)?$/,
]

// Packager's pruner leaves devDependencies in this npm 11 workspace, so build
// an exact allow-list of runtime packages from the production dependency tree.
// Only those modules (plus the directories leading to them) are copied.
function productionPackagePaths() {
  const raw = execSync('npm ls --omit=dev --all --parseable', {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  })
  const paths = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const rel = path.relative(ROOT, trimmed).replace(/\\/g, '/')
    if (rel.startsWith('node_modules/')) paths.push('/' + rel)
  }
  return paths
}
const prodPaths = productionPackagePaths()
function inProductionTree(rel) {
  const idx = rel.indexOf('/node_modules/')
  if (idx < 0) return null
  const candidate = rel.slice(idx)
  for (const prod of prodPaths) {
    if (candidate === prod || candidate.startsWith(prod + '/') || prod.startsWith(candidate + '/')) return true
  }
  return false
}
function ignore(file) {
  const rel = '/' + String(file).replace(/\\/g, '/').replace(/^\/+/, '')
  if (ignoredPaths.some(regex => regex.test(rel))) return true
  if (rel === '/node_modules' || rel === '/node_modules/.bin') return false
  if (rel.startsWith('/node_modules/') || rel.includes('/node_modules/')) {
    return inProductionTree(rel) !== true
  }
  return false
}

const started = Date.now()
const appPaths = await packager({
  dir: ROOT,
  out: outDir,
  name: 'Lingxi',
  executableName: 'Lingxi',
  appVersion: pkg.version,
  platform: 'win32',
  arch: 'x64',
  overwrite: true,
  asar: false,
  prune: true,
  ignore,
  icon: path.join(ROOT, 'assets', 'icon.ico'),
  electronZipDir: findElectronZipDir(),
  win32metadata: {
    CompanyName: 'Lingxi',
    FileDescription: '灵犀 LINGXI · 住在屏幕边上的光',
    ProductName: '灵犀 LINGXI',
    OriginalFilename: 'Lingxi.exe',
    InternalName: 'Lingxi',
  },
  quiet: false,
})

const output = appPaths[0]
const exe = path.join(output, 'Lingxi.exe')
if (!fs.existsSync(exe)) throw new Error(`Packaging finished without ${exe}`)
console.log(`\nLingxi packaged in ${((Date.now() - started) / 1000).toFixed(1)}s`)
console.log(exe)
