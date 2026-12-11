import { describe, it, expect } from 'vitest'
import { inlineImageType } from './mobileAttachments'

describe('inlineImageType (mobile-ui C3)', () => {
  it('only the four types the models take go inline', () => {
    expect(inlineImageType('image/jpeg')).toBe('image/jpeg')
    expect(inlineImageType('image/png')).toBe('image/png')
    // an iPhone photo in HEIC is uploaded as a file instead
    expect(inlineImageType('image/heic')).toBeNull()
    expect(inlineImageType('application/pdf')).toBeNull()
  })
})
