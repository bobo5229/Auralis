import { join } from 'node:path'
import type { Dirent } from 'node:fs'
import { readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { isSupportedAudioFile } from '@main/shared/audioFileFilter'

/** Recheck names only, just before archiving a missing track. A newly visible file
 * may be the destination of a move missed between two directory listings. */
export function confirmScanInventory(
  rootPath: string,
  containsPaths: (paths: string[]) => boolean,
  checkCanceled: () => void,
): boolean {
  const directories = [rootPath]
  let batch: string[] = []
  while (directories.length) {
    checkCanceled()
    const directory = directories.pop()!
    let entries: Dirent[]
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return false
    }
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) directories.push(path)
      else if (entry.isFile() && isSupportedAudioFile(path)) {
        batch.push(path)
        if (batch.length === 400) {
          checkCanceled()
          if (!containsPaths(batch)) return false
          batch = []
        }
      }
    }
  }
  return batch.length === 0 || containsPaths(batch)
}

export async function collectAudioFiles(
  directoryPath: string,
  onUnreadableDirectory: (directoryPath: string) => void,
  isCurrent: () => boolean = () => true,
): Promise<string[]> {
  const files: string[] = []
  await visitAudioFiles(
    directoryPath,
    onUnreadableDirectory,
    (path) => {
      files.push(path)
    },
    isCurrent,
  )
  return files
}

/** Discovery waits only for bounded reader capacity, rather than the entire inventory. */
export async function visitAudioFiles(
  directoryPath: string,
  onUnreadableDirectory: (directoryPath: string) => void,
  onFile: (filePath: string) => void | Promise<void>,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  async function collectDirectory(currentPath: string, isRoot: boolean): Promise<void> {
    if (!isCurrent()) return
    let entries: Dirent[]
    try {
      entries = await readdir(currentPath, { withFileTypes: true })
    } catch (error) {
      if (isRoot) throw error
      onUnreadableDirectory(currentPath)
      return
    }

    for (const entry of entries) {
      if (!isCurrent()) return
      const entryPath = join(currentPath, entry.name)
      if (entry.isDirectory()) {
        await collectDirectory(entryPath, false)
      } else if (entry.isFile() && isSupportedAudioFile(entryPath)) {
        // Append once, without spreading a whole subtree into function arguments.
        await onFile(entryPath)
      }
    }
  }

  await collectDirectory(directoryPath, true)
}
