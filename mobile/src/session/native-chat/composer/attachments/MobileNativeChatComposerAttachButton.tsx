import { useRef, useState, type RefObject } from 'react'
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  type TextInputInstance
} from 'react-native'
import {
  AtSign,
  Film,
  Goal,
  Image,
  Package,
  Paperclip,
  PencilRuler,
  Plus,
  Terminal
} from 'lucide-react-native'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet as inputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'
import { mobileNativeChatAttachActions } from './mobile-native-chat-attach-actions'

/** Plan mode as the + sheet's switch; absent where the chat has none. */
export type MobileNativeChatPlanSwitch = {
  on: boolean
  disabled: boolean
  set: (on: boolean) => Promise<unknown>
}

type AddSheet = {
  openFileMenu: () => void
  openSlashMenu: (kind: 'skill' | 'command') => void
  skillCount: number
}

/** The composer's + button: the add-to-message sheet in a structured chat, else the photo library. */
export function MobileNativeChatComposerAttachButton({
  onAttachImage,
  onAttachVideos,
  onAttachFiles,
  structured,
  isAttaching,
  disabled,
  field,
  menu,
  plan,
  onGoal
}: {
  onAttachImage: (() => void) | undefined
  onAttachVideos?: (() => void) | undefined
  onAttachFiles: (() => void) | undefined
  structured: boolean
  isAttaching: boolean
  disabled: boolean
  /** The field the add-to-message sheet gives the focus back to, if that had it. */
  field?: { focused: boolean; ref: RefObject<TextInputInstance | null> }
  /** A structured chat's add-to-message sheet; without it the button opens the photo library. */
  menu?: AddSheet
  plan?: MobileNativeChatPlanSwitch
  /** Enters goal mode; absent while it is on or where the chat has none. */
  onGoal?: (() => void) | undefined
}): React.JSX.Element | null {
  const inputStyles = useThemedStyles(inputStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [attachOpen, setAttachOpen] = useState(false)
  // The tap itself must not take the focus: what had it is read as the button is pressed.
  const keepsFocus = useKeyboardPersistingTaps('always')
  const hadFocus = useRef(false)
  // A structured chat opens its full add-to-message sheet; a composer with video/file attachments opens the media sheet; photo-only opens the library directly.
  const sheet = structured ? menu : undefined
  const mediaActions =
    !sheet && (onAttachVideos || onAttachFiles)
      ? mobileNativeChatAttachActions({
          onPhotos: onAttachImage,
          onVideos: onAttachVideos,
          onFiles: onAttachFiles,
          t
        })
      : null
  const open = sheet || mediaActions?.length ? () => setAttachOpen(true) : onAttachImage
  if (!open) {
    return null
  }
  const attachPress = () => {
    hadFocus.current = field?.focused === true
    Keyboard.dismiss()
    open()
  }
  return (
    <>
      <Pressable
        ref={keepsFocus}
        accessibilityRole="button"
        accessibilityLabel={
          sheet || mediaActions?.length
            ? t('chat.composer.addToMessage', 'Add to message')
            : t('chat.composer.attachImage', 'Attach image')
        }
        style={({ pressed }) => [inputStyles.controlButton, pressed && inputStyles.pressed]}
        onPress={attachPress}
        disabled={isAttaching || disabled}
        hitSlop={COMPOSER_CONTROL_HIT_SLOP}
      >
        {isAttaching ? (
          <ActivityIndicator size="small" color={colors.textSecondary} />
        ) : (
          <Plus size={19} color={colors.textPrimary} strokeWidth={2} />
        )}
      </Pressable>
      {sheet ? (
        <AddToMessageSheet
          visible={attachOpen}
          onClose={() => setAttachOpen(false)}
          onDismissed={() => {
            if (hadFocus.current) {
              field?.ref.current?.focus()
            }
          }}
          sheet={sheet}
          onPhotos={onAttachImage}
          onVideos={onAttachVideos}
          onFiles={onAttachFiles}
          plan={plan}
          onGoal={onGoal}
        />
      ) : mediaActions?.length ? (
        <ActionSheetModal
          visible={attachOpen}
          onClose={() => setAttachOpen(false)}
          actions={mediaActions}
        />
      ) : null}
    </>
  )
}

function AddToMessageSheet({
  visible,
  onClose,
  onDismissed,
  sheet,
  onPhotos,
  onVideos,
  onFiles,
  plan,
  onGoal
}: {
  visible: boolean
  onClose: () => void
  /** It leaves with nothing picked. */
  onDismissed: () => void
  sheet: AddSheet
  onPhotos: (() => void) | undefined
  onVideos: (() => void) | undefined
  onFiles: (() => void) | undefined
  plan: MobileNativeChatPlanSwitch | undefined
  onGoal: (() => void) | undefined
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [planPending, setPlanPending] = useState<boolean | null>(null)
  // The phone's own pickers wait for the sheet to go: iOS cannot present them over its Modal.
  // On web, run synchronously inside the tap so WKWebView keeps user activation for <input type="file">.
  const afterCloseRef = useRef<(() => void) | null>(null)
  // The rest needs only the focus, which the sheet lets go of as it leaves.
  const onLeaveRef = useRef<(() => void) | null>(null)
  const closeThen =
    (action: () => void, when = onLeaveRef, immediateOnWeb = false) =>
    () => {
      if (immediateOnWeb && Platform.OS === 'web') {
        onClose()
        action()
        return
      }
      when.current = action
      onClose()
    }
  const icon = (Icon: typeof Image) => <Icon size={16} color={colors.textSecondary} />
  const planOn = planPending ?? plan?.on === true
  const setPlan = (on: boolean) => {
    if (!plan || planPending !== null) {
      return
    }
    setPlanPending(on)
    void plan.set(on).finally(() => setPlanPending(null))
  }
  const planLabel = t('session.nativeChatAttachActions.plan', 'Plan first')
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onLeave={() => {
        const run = onLeaveRef.current
        onLeaveRef.current = null
        if (run) {
          run()
        } else if (!afterCloseRef.current) {
          onDismissed()
        }
      }}
      onAfterClose={() => {
        // A row tapped on the way out, too late for the other, still does what it says.
        const picker = afterCloseRef.current
        const run = picker ?? onLeaveRef.current
        afterCloseRef.current = null
        onLeaveRef.current = null
        if (picker) {
          Keyboard.dismiss()
        }
        run?.()
      }}
      dragContentToDismiss
    >
      <SheetHeader title={t('chat.composer.addToMessage', 'Add to message')} />
      {onPhotos || onVideos || onFiles ? (
        <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
          {onPhotos ? (
            <ListRow
              key="photos"
              title={t('session.nativeChatAttachActions.photos', 'Photos')}
              leading={icon(Image)}
              onPress={closeThen(onPhotos, afterCloseRef, true)}
            />
          ) : null}
          {onVideos ? (
            <ListRow
              key="videos"
              title={t('session.nativeChatAttachActions.videos', 'Videos')}
              leading={icon(Film)}
              onPress={closeThen(onVideos, afterCloseRef, true)}
            />
          ) : null}
          {onFiles ? (
            <ListRow
              key="files"
              title={t('session.nativeChatAttachActions.files', 'Files')}
              leading={icon(Paperclip)}
              onPress={closeThen(onFiles, afterCloseRef, true)}
            />
          ) : null}
        </ListGroup>
      ) : null}
      <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
        <ListRow
          key="workspaceFile"
          title={t('session.nativeChatAttachActions.workspaceFile', 'Workspace file')}
          leading={icon(AtSign)}
          onPress={closeThen(sheet.openFileMenu)}
        />
        <ListRow
          key="skills"
          title={t('session.nativeChatAttachActions.skills', 'Skills')}
          leading={icon(Package)}
          {...(sheet.skillCount > 0 ? { value: String(sheet.skillCount) } : {})}
          onPress={closeThen(() => sheet.openSlashMenu('skill'))}
        />
        <ListRow
          key="commands"
          title={t('session.nativeChatAttachActions.commands', 'Commands')}
          leading={icon(Terminal)}
          onPress={closeThen(() => sheet.openSlashMenu('command'))}
        />
      </ListGroup>
      {plan || onGoal ? (
        <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
          {plan ? (
            <ListRow
              key="plan"
              title={planLabel}
              leading={icon(PencilRuler)}
              accessory={
                <MobileSwitch
                  value={planOn}
                  disabled={plan.disabled || planPending !== null}
                  accessibilityLabel={planLabel}
                  onValueChange={setPlan}
                />
              }
            />
          ) : null}
          {onGoal ? (
            <ListRow
              key="goal"
              title={t('session.nativeChatAttachActions.goal', 'Set a goal')}
              leading={icon(Goal)}
              onPress={closeThen(onGoal)}
            />
          ) : null}
        </ListGroup>
      ) : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  group: { marginTop: spacing.lg }
}))
