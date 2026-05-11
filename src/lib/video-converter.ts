import { FFmpeg } from '@ffmpeg/ffmpeg'
import { toBlobURL, fetchFile } from '@ffmpeg/util'

let ffmpegInstance: FFmpeg | null = null
let loadPromise: Promise<void> | null = null

const CORE_VERSION = '0.12.6'
const BASE_URL = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`

export type VideoOutputFormat = 'webm' | 'image-sequence'

export interface VideoConversionProgress {
  phase: 'loading' | 'converting' | 'extracting'
  progress: number // 0-1
  message: string
}

async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpegInstance) return ffmpegInstance

  const ffmpeg = new FFmpeg()
  ffmpegInstance = ffmpeg

  if (!loadPromise) {
    loadPromise = ffmpeg.load({
      coreURL: await toBlobURL(`${BASE_URL}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${BASE_URL}/ffmpeg-core.wasm`, 'application/wasm'),
    }).then(() => {})
  }

  await loadPromise
  return ffmpeg
}

function getExtension(filename: string): string {
  return filename.split('.').pop()?.toLowerCase() || ''
}

export const VIDEO_EXTENSIONS = ['mov', 'mp4', 'avi', 'mkv', 'webm', 'mxf', 'prores']
export const VIDEO_MIME_TYPES = ['video/quicktime', 'video/mp4', 'video/x-msvideo', 'video/x-matroska', 'video/webm']

export function isVideoFile(file: File): boolean {
  if (VIDEO_MIME_TYPES.includes(file.type)) return true
  const ext = getExtension(file.name)
  return VIDEO_EXTENSIONS.includes(ext)
}

export async function convertVideoToWebM(
  file: File,
  onProgress?: (p: VideoConversionProgress) => void
): Promise<Blob> {
  onProgress?.({ phase: 'loading', progress: 0, message: 'Loading FFmpeg...' })

  const ffmpeg = await getFFmpeg()

  ffmpeg.on('progress', ({ progress }) => {
    onProgress?.({
      phase: 'converting',
      progress: Math.min(progress, 1),
      message: `Converting... ${Math.round(Math.min(progress, 1) * 100)}%`
    })
  })

  const ext = getExtension(file.name) || 'mov'
  const inputName = `input.${ext}`
  const outputName = 'output.webm'

  onProgress?.({ phase: 'converting', progress: 0, message: 'Writing input file...' })
  await ffmpeg.writeFile(inputName, await fetchFile(file))

  onProgress?.({ phase: 'converting', progress: 0.05, message: 'Encoding WebM with alpha...' })

  await ffmpeg.exec([
    '-i', inputName,
    '-c:v', 'libvpx-vp9',
    '-pix_fmt', 'yuva420p',
    '-crf', '23',
    '-b:v', '0',
    '-auto-alt-ref', '0',
    '-an',
    outputName
  ])

  const data = await ffmpeg.readFile(outputName) as Uint8Array

  // Cleanup
  await ffmpeg.deleteFile(inputName)
  await ffmpeg.deleteFile(outputName)

  onProgress?.({ phase: 'converting', progress: 1, message: 'Done!' })

  return new Blob([data.slice().buffer as ArrayBuffer], { type: 'video/webm' })
}

export async function extractVideoFrames(
  file: File,
  onProgress?: (p: VideoConversionProgress) => void
): Promise<{ frames: Blob[]; baseName: string }> {
  onProgress?.({ phase: 'loading', progress: 0, message: 'Loading FFmpeg...' })

  const ffmpeg = await getFFmpeg()

  ffmpeg.on('progress', ({ progress }) => {
    onProgress?.({
      phase: 'extracting',
      progress: Math.min(progress, 1),
      message: `Extracting frames... ${Math.round(Math.min(progress, 1) * 100)}%`
    })
  })

  const ext = getExtension(file.name) || 'mov'
  const inputName = `input.${ext}`
  const baseName = file.name.replace(/\.[^/.]+$/, '')

  onProgress?.({ phase: 'extracting', progress: 0, message: 'Writing input file...' })
  await ffmpeg.writeFile(inputName, await fetchFile(file))

  onProgress?.({ phase: 'extracting', progress: 0.05, message: 'Extracting frames as PNG...' })

  await ffmpeg.exec([
    '-i', inputName,
    '-f', 'image2',
    'frame_%04d.png'
  ])

  // Read all extracted frames
  const frames: Blob[] = []
  let frameIndex = 1
  while (true) {
    const frameName = `frame_${String(frameIndex).padStart(4, '0')}.png`
    try {
      const frameData = await ffmpeg.readFile(frameName) as Uint8Array
      frames.push(new Blob([frameData.slice().buffer as ArrayBuffer], { type: 'image/png' }))
      await ffmpeg.deleteFile(frameName)
      frameIndex++
    } catch {
      break
    }
  }

  await ffmpeg.deleteFile(inputName)

  onProgress?.({ phase: 'extracting', progress: 1, message: `Extracted ${frames.length} frames` })

  return { frames, baseName }
}
