import { describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../src/shared/agent-session/agent-session-attachments'
import {
  applyPromptStashEntryToMobileDraft,
  listMobilePromptStash,
  mergePromptStashText,
  MobilePromptStashHostUnsupportedError
} from './mobile-prompt-stash-operations'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../composer/drafts/mobile-native-chat-draft-inputs'
import {
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText
} from '../composer/drafts/mobile-native-chat-draft-store'

describe('mobile prompt-stash operations', () => {
  it('merges stashed text cleanly onto empty or existing drafts', () => {
    expect(mergePromptStashText('', 'Notes on demo.mp4:\nAt 0:02:\n1. Fix alignment')).toBe(
      'Notes on demo.mp4:\nAt 0:02:\n1. Fix alignment'
    )
    expect(mergePromptStashText('Existing prompt', 'New notes')).toBe(
      'Existing prompt\n\nNew notes'
    )
    expect(mergePromptStashText('Existing prompt', '   ')).toBe('Existing prompt')
  })

  it('applies text and deduplicates/caps images into mobile draft without sending', () => {
    const scope = 'host-1\0ws-stash-test\0tab-1'
    const destination = mobileNativeChatDraftDestination(scope)
    editMobileNativeChatDraft(scope, 'Existing')
    updateMobileNativeChatDraftInputs(destination, () => ({
      images: [
        { id: 'existing-1', path: '/host/frame-1.png', previewUri: 'data:image/png;base64,a' }
      ],
      files: [],
      skills: []
    }))

    const incomingImages = Array.from(
      { length: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT + 2 },
      (_, i) => ({
        id: `img-${i}`,
        path: `/host/frame-${i + 1}.png`
      })
    )
    const outcome = applyPromptStashEntryToMobileDraft(scope, {
      id: 'entry-1',
      createdAt: 1000,
      draft: {
        text: 'Video notes text',
        images: [...incomingImages, { id: 'broken', path: '', unavailableName: 'missing.png' }]
      }
    })

    expect(outcome.applied).toBe(true)
    expect(outcome.unavailableImageCount).toBe(1)
    expect(outcome.droppedImageCount).toBe(2)
    expect(readMobileNativeChatDraftText(scope)).toBe('Existing\n\nVideo notes text')
    const inputs = readMobileNativeChatDraftInputs(scope)
    expect(inputs.images).toHaveLength(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)
    expect(inputs.images[0]?.path).toBe('/host/frame-1.png')
    expect(inputs.images[1]?.path).toBe('/host/frame-2.png')
    expect(inputs.images[1]?.previewUri).toBe('')
  })

  it('maps method_not_found to MobilePromptStashHostUnsupportedError', async () => {
    const client = {
      sendRequest: vi.fn().mockResolvedValue({
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method' }
      })
    }
    await expect(listMobilePromptStash(client, 'ws-1')).rejects.toBeInstanceOf(
      MobilePromptStashHostUnsupportedError
    )
  })
})
