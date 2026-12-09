import { describe, expect, it } from 'vitest'
import { SHARE_PROBLEMS, isVideoFile, shareFileProblem, shareProblems } from '../../../app/utils/shareUpload'

// The checks the share sheet makes before anything is sent (app/utils/shareUpload.ts).

const MB = 1024 * 1024
const file = (name: string, type: string, size = 1000) => {
  const made = new File(['x'], name, { type })
  // A real 200 MB file would only slow the test down: the checks read the size.
  Object.defineProperty(made, 'size', { value: size })
  return made
}

describe('isVideoFile', () => {
  it('goes by the type, and by the name only when there is no type', () => {
    expect(isVideoFile(file('a.mp4', 'video/mp4'))).toBe(true)
    expect(isVideoFile(file('a.bin', 'video/x-unknown'))).toBe(true)
    for (const name of ['a.mp4', 'a.M4V', 'a.mov', 'a.webm', 'a.3gp', 'a.mkv']) expect(isVideoFile(file(name, '')), name).toBe(true)
    expect(isVideoFile(file('a.mp4', 'application/octet-stream'))).toBe(false)
    expect(isVideoFile(file('a.jpg', ''))).toBe(false)
    expect(isVideoFile(file('a.jpg', 'image/jpeg'))).toBe(false)
  })
})

describe('shareFileProblem', () => {
  it('lets a picture and a video through, each within its own size', () => {
    expect(shareFileProblem(file('a.jpg', 'image/jpeg', 25 * MB))).toBeNull()
    expect(shareFileProblem(file('a.mp4', 'video/mp4', 200 * MB))).toBeNull()
  })

  it('names the kind that is too big', () => {
    expect(shareFileProblem(file('a.jpg', 'image/jpeg', 25 * MB + 1))).toBe('That photo is too big. The most is 25 MB')
    expect(shareFileProblem(file('a.mp4', 'video/mp4', 200 * MB + 1))).toBe('That video is too big. The most is 200 MB')
    // A video may be larger than a picture may.
    expect(shareFileProblem(file('a.mp4', 'video/mp4', 26 * MB))).toBeNull()
  })

  it('refuses what is neither', () => {
    expect(shareFileProblem(file('a.pdf', 'application/pdf'))).toBe('That file isn\'t a picture or a video')
    expect(shareFileProblem(file('a.txt', ''))).toBe(SHARE_PROBLEMS.notMedia)
  })
})

describe('shareProblems', () => {
  it('counts the pictures against 100 MB, and a share with a video in it against 250 MB', () => {
    const pictures = Array.from({ length: 5 }, (_, index) => file(`p${index}.jpg`, 'image/jpeg', 21 * MB))
    expect(shareProblems(pictures)).toEqual(['That\'s too much at once. The most is 100 MB'])
    // The video's bytes don't count against the pictures' 100 MB.
    expect(shareProblems([file('a.jpg', 'image/jpeg', 20 * MB), file('a.mp4', 'video/mp4', 150 * MB)])).toEqual([])
    expect(shareProblems([file('a.jpg', 'image/jpeg', 20 * MB), file('a.mp4', 'video/mp4', 200 * MB), file('b.mp4', 'video/mp4', 31 * MB)])).toEqual(['That\'s too much at once. The most is 250 MB'])
  })

  it('says too many once the count passes 20', () => {
    expect(shareProblems(Array.from({ length: 21 }, (_, index) => file(`p${index}.jpg`, 'image/jpeg')))).toEqual([SHARE_PROBLEMS.tooMany])
  })
})
