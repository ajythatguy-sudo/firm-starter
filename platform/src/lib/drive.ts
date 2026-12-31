import { google, type drive_v3 } from 'googleapis'

const DRIVE_CLIENT_ID = process.env.DRIVE_CLIENT_ID
const DRIVE_CLIENT_SECRET = process.env.DRIVE_CLIENT_SECRET
const DRIVE_REFRESH_TOKEN = process.env.DRIVE_REFRESH_TOKEN

let _drive: drive_v3.Drive | null = null
function drive(): drive_v3.Drive {
  if (_drive) return _drive
  if (!DRIVE_CLIENT_ID || !DRIVE_CLIENT_SECRET || !DRIVE_REFRESH_TOKEN) {
    throw new Error('[drive] missing DRIVE_CLIENT_ID / DRIVE_CLIENT_SECRET / DRIVE_REFRESH_TOKEN')
  }
  const oauth2 = new google.auth.OAuth2(DRIVE_CLIENT_ID, DRIVE_CLIENT_SECRET)
  oauth2.setCredentials({ refresh_token: DRIVE_REFRESH_TOKEN })
  _drive = google.drive({ version: 'v3', auth: oauth2 })
  return _drive
}

export interface DriveVideo {
  driveFileId: string
  title: string
  mimeType: string
  thumbnailUrl: string | null
  durationSeconds: number | null
  modifiedAt: string | null
  webViewLink: string | null
}

const MAX_DEPTH = 6

export async function listFolderVideos(folderId: string): Promise<DriveVideo[]> {
  try {
    const out: DriveVideo[] = []
    const seenFolders = new Set<string>()

    const queue: Array<[string, number]> = [[folderId, 0]]
    while (queue.length > 0) {
      const [currentId, depth] = queue.shift()!
      if (seenFolders.has(currentId)) continue
      seenFolders.add(currentId)
      let pageToken: string | undefined = undefined
      do {

        const res: any = await drive().files.list({
          q: `'${currentId}' in parents and trashed = false and (mimeType contains 'video/' or mimeType = 'application/vnd.google-apps.folder')`,
          fields: 'nextPageToken, files(id, name, mimeType, thumbnailLink, videoMediaMetadata(durationMillis), modifiedTime, webViewLink)',
          pageSize: 100,
          pageToken,
          orderBy: 'createdTime',
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        })
        for (const f of res.data.files || []) {
          if (!f.id) continue
          if (f.mimeType === 'application/vnd.google-apps.folder') {
            if (depth < MAX_DEPTH) queue.push([f.id, depth + 1])
            continue
          }
          out.push({
            driveFileId: f.id,
            title: f.name || 'Untitled',
            mimeType: f.mimeType || 'video/mp4',

            thumbnailUrl: f.id ? `https://drive.google.com/thumbnail?id=${f.id}&sz=w800` : (f.thumbnailLink || null),
            durationSeconds: f.videoMediaMetadata?.durationMillis
              ? Math.round(Number(f.videoMediaMetadata.durationMillis) / 1000)
              : null,
            modifiedAt: f.modifiedTime || null,
            webViewLink: f.webViewLink || null,
          })
        }
        pageToken = res.data.nextPageToken || undefined
      } while (pageToken)
    }
    return out
  } catch (err: any) {
    console.error('[drive] listFolderVideos failed:', err?.message || err)
    return []
  }
}

export async function getAuthIdentity(): Promise<{ email: string | null; displayName: string | null; error?: string }> {
  try {
    const res: any = await drive().about.get({ fields: 'user(emailAddress, displayName)' })
    return {
      email: res.data?.user?.emailAddress || null,
      displayName: res.data?.user?.displayName || null,
    }
  } catch (err: any) {
    console.error('[drive] getAuthIdentity failed:', err?.message || err)
    return {
      email: null,
      displayName: null,
      error: err?.response?.data?.error?.message
        || err?.errors?.[0]?.message
        || err?.message
        || String(err),
    }
  }
}

export function driveEmbedUrl(driveFileId: string): string {
  return `https://drive.google.com/file/d/${driveFileId}/preview`
}
