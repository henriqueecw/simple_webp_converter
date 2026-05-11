import { useState, useCallback } from 'react'
import { ImageSequence, ImageFile, detectSequences } from '@/lib/sequence-detector'
import { ConversionSettings, DEFAULT_SETTINGS, convertToWebP, getWebPFileName } from '@/lib/converter'
import { isVideoFile, convertVideoToWebM, extractVideoFrames } from '@/lib/video-converter'
import JSZip from 'jszip'
import { saveAs } from 'file-saver'

export function useImageConverter() {
  const [sequences, setSequences] = useState<ImageSequence[]>([])
  const [settings, setSettings] = useState<ConversionSettings>(DEFAULT_SETTINGS)
  const [isConverting, setIsConverting] = useState(false)

  const addFiles = useCallback(async (files: File[]) => {
    const imageFiles = files.filter(f => !isVideoFile(f))
    const videoFiles = files.filter(f => isVideoFile(f))

    // Handle image files normally
    const newSequences = imageFiles.length > 0 ? detectSequences(imageFiles) : []

    // Create entries for video files
    const videoSequences: ImageSequence[] = videoFiles.map((vf, i) => {
      const baseName = vf.name.replace(/\.[^/.]+$/, '')
      return {
        id: `video-${baseName}-${i}-${Date.now()}`,
        baseName,
        images: [],
        isSequence: false,
        isVideo: true,
        missingFrames: [],
        totalOriginalSize: vf.size,
        totalConvertedSize: 0,
        videoBlob: null,
        videoStatus: 'pending' as const,
        videoProgress: 0,
        videoProgressMessage: 'Waiting...',
      }
    })

    const allNew = [...newSequences, ...videoSequences]
    setSequences(prev => [...prev, ...allNew])
    setIsConverting(true)

    // Convert images
    for (const sequence of newSequences) {
      for (const image of sequence.images) {
        try {
          setSequences(prev => prev.map(seq => ({
            ...seq,
            images: seq.images.map(img =>
              img.id === image.id ? { ...img, status: 'converting' as const } : img
            )
          })))

          const blob = await convertToWebP(image.file, settings)

          setSequences(prev => prev.map(seq => ({
            ...seq,
            images: seq.images.map(img =>
              img.id === image.id
                ? {
                    ...img,
                    status: 'done' as const,
                    convertedBlob: blob,
                    convertedSize: blob.size
                  }
                : img
            )
          })))
        } catch (error) {
          setSequences(prev => prev.map(seq => ({
            ...seq,
            images: seq.images.map(img =>
              img.id === image.id
                ? {
                    ...img,
                    status: 'error' as const,
                    error: error instanceof Error ? error.message : 'Unknown error'
                  }
                : img
            )
          })))
        }
      }
    }

    // Convert video files
    for (let vi = 0; vi < videoFiles.length; vi++) {
      const vf = videoFiles[vi]
      const seqId = videoSequences[vi].id

      try {
        setSequences(prev => prev.map(seq =>
          seq.id === seqId
            ? { ...seq, videoStatus: 'converting' as const, videoProgress: 0 }
            : seq
        ))

        if (settings.videoOutputFormat === 'webm') {
          const webmBlob = await convertVideoToWebM(vf, (p) => {
            setSequences(prev => prev.map(seq =>
              seq.id === seqId
                ? { ...seq, videoProgress: p.progress, videoProgressMessage: p.message }
                : seq
            ))
          })

          setSequences(prev => prev.map(seq =>
            seq.id === seqId
              ? {
                  ...seq,
                  videoStatus: 'done' as const,
                  videoBlob: webmBlob,
                  totalConvertedSize: webmBlob.size,
                  videoProgress: 1,
                  videoProgressMessage: 'Done!'
                }
              : seq
          ))
        } else {
          // Image sequence mode: extract frames then convert to webp
          const { frames, baseName } = await extractVideoFrames(vf, (p) => {
            setSequences(prev => prev.map(seq =>
              seq.id === seqId
                ? { ...seq, videoProgress: p.progress * 0.5, videoProgressMessage: p.message }
                : seq
            ))
          })

          // Create ImageFile entries from extracted frames
          const imageFiles: ImageFile[] = frames.map((frameBlob, fi) => {
            const frameName = `${baseName}_${String(fi + 1).padStart(4, '0')}.png`
            const file = new File([frameBlob], frameName, { type: 'image/png' })
            return {
              id: `${seqId}-frame-${fi}`,
              file,
              name: frameName,
              baseName,
              frameNumber: fi + 1,
              originalSize: frameBlob.size,
              convertedSize: null,
              convertedBlob: null,
              status: 'pending' as const
            }
          })

          // Update sequence with extracted frames
          setSequences(prev => prev.map(seq =>
            seq.id === seqId
              ? { ...seq, images: imageFiles, isSequence: true, videoProgressMessage: 'Converting frames to WebP...' }
              : seq
          ))

          // Convert each frame to webp
          for (let fi = 0; fi < imageFiles.length; fi++) {
            const img = imageFiles[fi]
            try {
              setSequences(prev => prev.map(seq =>
                seq.id === seqId
                  ? {
                      ...seq,
                      images: seq.images.map(im =>
                        im.id === img.id ? { ...im, status: 'converting' as const } : im
                      ),
                      videoProgress: 0.5 + (fi / imageFiles.length) * 0.5,
                      videoProgressMessage: `Converting frame ${fi + 1}/${imageFiles.length}...`
                    }
                  : seq
              ))

              const blob = await convertToWebP(img.file, settings)

              setSequences(prev => prev.map(seq =>
                seq.id === seqId
                  ? {
                      ...seq,
                      images: seq.images.map(im =>
                        im.id === img.id
                          ? { ...im, status: 'done' as const, convertedBlob: blob, convertedSize: blob.size }
                          : im
                      )
                    }
                  : seq
              ))
            } catch (error) {
              setSequences(prev => prev.map(seq =>
                seq.id === seqId
                  ? {
                      ...seq,
                      images: seq.images.map(im =>
                        im.id === img.id
                          ? { ...im, status: 'error' as const, error: error instanceof Error ? error.message : 'Unknown error' }
                          : im
                      )
                    }
                  : seq
              ))
            }
          }

          setSequences(prev => prev.map(seq =>
            seq.id === seqId
              ? { ...seq, videoStatus: 'done' as const, videoProgress: 1, videoProgressMessage: 'Done!' }
              : seq
          ))
        }
      } catch (error) {
        setSequences(prev => prev.map(seq =>
          seq.id === seqId
            ? {
                ...seq,
                videoStatus: 'error' as const,
                videoError: error instanceof Error ? error.message : 'Video conversion failed',
                videoProgressMessage: 'Error'
              }
            : seq
        ))
      }
    }

    setIsConverting(false)
  }, [settings])

  const downloadSingle = useCallback((image: ImageFile) => {
    if (!image.convertedBlob) return
    saveAs(image.convertedBlob, getWebPFileName(image.name))
  }, [])

  const downloadVideo = useCallback((sequence: ImageSequence) => {
    if (!sequence.videoBlob) return
    saveAs(sequence.videoBlob, `${sequence.baseName}.webm`)
  }, [])

  const downloadSequence = useCallback(async (sequence: ImageSequence) => {
    // If it's a video with webm output, download the webm directly
    if (sequence.isVideo && sequence.videoBlob) {
      downloadVideo(sequence)
      return
    }

    const completedImages = sequence.images.filter(img => img.status === 'done' && img.convertedBlob)

    if (completedImages.length === 0) return

    if (completedImages.length === 1) {
      downloadSingle(completedImages[0])
      return
    }

    const zip = new JSZip()

    for (const image of completedImages) {
      if (image.convertedBlob) {
        zip.file(getWebPFileName(image.name), image.convertedBlob)
      }
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' })
    saveAs(zipBlob, `${sequence.baseName}.zip`)
  }, [downloadSingle, downloadVideo])

  const downloadAll = useCallback(async () => {
    const zip = new JSZip()

    for (const sequence of sequences) {
      if (sequence.isVideo && sequence.videoBlob) {
        zip.file(`${sequence.baseName}.webm`, sequence.videoBlob)
        continue
      }

      const folder = sequences.length > 1 ? zip.folder(sequence.baseName) : zip

      for (const image of sequence.images) {
        if (image.status === 'done' && image.convertedBlob) {
          folder?.file(getWebPFileName(image.name), image.convertedBlob)
        }
      }
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' })
    saveAs(zipBlob, 'converted.zip')
  }, [sequences])

  const clear = useCallback(() => {
    setSequences([])
  }, [])

  const updateSettings = useCallback((newSettings: ConversionSettings) => {
    setSettings(newSettings)
  }, [])

  return {
    sequences,
    settings,
    isConverting,
    addFiles,
    downloadSingle,
    downloadSequence,
    downloadAll,
    clear,
    updateSettings
  }
}
