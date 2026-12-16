import { StyleSheet } from 'react-native'
import { feedback, radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'

export const mobilePromptStashStylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    minHeight: 320,
    backgroundColor: colors.sheetSurface
  },
  body: {
    flex: 1
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.md
  },
  editBodyContent: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.md
  },
  stashDraftButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.accentBlue,
    borderRadius: radii.control,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg
  },
  stashDraftButtonLabel: {
    ...type.rowTitle,
    fontWeight: '600',
    color: colors.onAccent
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.lg,
    gap: spacing.sm
  },
  emptyText: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  card: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    gap: spacing.sm
  },
  cardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  sourcePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1,
    backgroundColor: colors.bgPanel,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3
  },
  sourceText: {
    ...type.meta,
    color: colors.textSecondary,
    flexShrink: 1
  },
  metaAge: {
    ...type.meta,
    color: colors.textMuted
  },
  cardText: {
    ...type.chatRow,
    color: colors.textPrimary
  },
  thumbStrip: {
    gap: spacing.sm,
    paddingVertical: 2
  },
  thumbWrap: {
    width: 84,
    gap: 3,
    position: 'relative'
  },
  thumbImage: {
    width: 84,
    height: 60,
    borderRadius: radii.tile,
    backgroundColor: colors.bgBase
  },
  thumbFallback: {
    width: 84,
    height: 60,
    borderRadius: radii.tile,
    backgroundColor: colors.bgPanel,
    alignItems: 'center',
    justifyContent: 'center'
  },
  thumbLabel: {
    fontSize: 11,
    lineHeight: 14,
    color: colors.textMuted
  },
  thumbRemove: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center'
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: spacing.xs
  },
  applyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.accentBlue,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: 6
  },
  applyLabel: {
    ...type.meta,
    fontWeight: '600',
    color: colors.onAccent
  },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.bgPanel,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: 6
  },
  secondaryLabel: {
    ...type.meta,
    fontWeight: '500',
    color: colors.textPrimary
  },
  iconButton: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    backgroundColor: colors.bgPanel,
    alignItems: 'center',
    justifyContent: 'center'
  },
  attachBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3
  },
  attachCount: {
    ...type.meta,
    color: colors.textMuted
  },
  spacer: {
    flex: 1
  },
  editInput: {
    minHeight: 160,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.inputBorder,
    padding: spacing.md,
    ...type.chatRow,
    color: colors.textPrimary
  },
  editImagesSection: {
    gap: spacing.sm
  },
  sectionLabel: {
    ...type.meta,
    color: colors.textSecondary
  },
  footerNote: {
    ...type.meta,
    color: colors.textMuted,
    textAlign: 'center',
    paddingVertical: spacing.sm
  },
  disabled: {
    opacity: feedback.disabledOpacity
  }
}))
