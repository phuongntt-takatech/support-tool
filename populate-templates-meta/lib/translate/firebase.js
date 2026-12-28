import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { cert, deleteApp, initializeApp } from 'firebase-admin/app'
import { getDatabase } from 'firebase-admin/database'
import { getStorage } from 'firebase-admin/storage'

export const TREE_PATH = 'poster-maker/debug-template-tree'

export async function connectFirebase(projectDir, env = process.env) {
  for (const key of ['FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_DB_URL', 'FIREBASE_STORAGE_BUCKET']) {
    if (!env[key]) throw new Error(`Missing env: ${key}`)
  }
  const serviceAccount = JSON.parse(await readFile(resolve(projectDir, env.FIREBASE_SERVICE_ACCOUNT), 'utf8'))
  const app = initializeApp({
    credential: cert(serviceAccount),
    databaseURL: env.FIREBASE_DB_URL,
    storageBucket: env.FIREBASE_STORAGE_BUCKET,
  }, 'translate')
  return { db: getDatabase(app), bucket: getStorage(app).bucket(), close: () => deleteApp(app) }
}

export async function readTree(db) {
  return (await db.ref(TREE_PATH).once('value')).val() ?? {}
}
