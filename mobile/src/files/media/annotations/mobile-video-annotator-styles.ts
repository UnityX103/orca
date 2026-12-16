import { StyleSheet } from 'react-native'
import { NATIVE_CHAT_NOTE_MARK_BLUE } from '../../../../../src/shared/native-chat/media-notes/media-notes-draw-marks'
import { feedback, radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'

export const mobileVideoAnnotatorStylesSheet = themedStyleSheet((colors) => ({
  panel: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
    gap: spacing.sm
  },
  transportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  transportButton: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center'
  },
  stepChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    height: 28,
    paddingHorizontal: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised
  },
  stepText: {
    fontSize: 11,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums']
  },
  scrubberWrap: {
    flex: 1,
    minWidth: 40,
    paddingHorizontal: 4
  },
  timeReadout: {
    ...type.meta,
    fontSize: 11,
    color: colors.textSecondary
  },
  statusLine: {
    ...type.meta,
    color: colors.statusAmberText
  },
  editorBox: {
    backgroundColor: colors.bgRaised,
    borderRadius: radii.control,
    padding: spacing.sm,
    gap: spacing.xs
  },
  editorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  editorTitle: {
    ...type.meta,
    color: colors.textSecondary,
    flex: 1
  },
  editorInputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm
  },
  editorInput: {
    flex: 1,
    minHeight: 40,
    maxHeight: 96,
    backgroundColor: colors.bgPanel,
    borderRadius: radii.tile,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.inputBorder,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    ...type.chatRow,
    color: colors.textPrimary
  },
  commitButton: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    backgroundColor: colors.accentBlue,
    alignItems: 'center',
    justifyContent: 'center'
  },
  notesSection: {
    gap: spacing.xs
  },
  notesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  notesTitle: {
    ...type.meta,
    color: colors.textSecondary,
    flex: 1
  },
  notesHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  clearButton: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 2
  },
  clearButtonText: {
    ...type.meta,
    color: colors.textMuted
  },
  exitButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised
  },
  exitButtonText: {
    ...type.meta,
    fontWeight: '600',
    color: colors.textPrimary
  },
  notesList: {
    maxHeight: 132
  },
  notesListContent: {
    gap: 6
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.bgRaised,
    borderRadius: radii.tile,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6
  },
  noteRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm
  },
  numberBadge: {
    width: 20,
    height: 20,
    borderRadius: radii.pill,
    backgroundColor: NATIVE_CHAT_NOTE_MARK_BLUE,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1
  },
  numberBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ffffff'
  },
  noteBody: {
    flex: 1,
    gap: 2
  },
  noteText: {
    ...type.rowSubtitle,
    color: colors.textPrimary
  },
  noteTime: {
    fontSize: 11,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  smallIconButton: {
    width: 28,
    height: 28,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  footerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: 2
  },
  copyButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 38,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  copyButtonText: {
    ...type.meta,
    fontWeight: '600',
    color: colors.textPrimary
  },
  stashButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 38,
    borderRadius: radii.control,
    backgroundColor: colors.accentBlue
  },
  stashButtonText: {
    ...type.meta,
    fontWeight: '600',
    color: colors.onAccent
  },
  disabled: {
    opacity: feedback.disabledOpacity
  }
}))
