import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, Pencil, Save } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import type { PreviewMediaNavigation } from '../media/use-worktree-media-siblings'
import { MobileFilePreviewMoreButton } from './MobileFilePreviewMoreButton'
import {
  MobilePreviewSourceTabs,
  previewSourceSwitchLabels,
  type MobilePreviewMode
} from './documents/MobilePreviewSourceTabs'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import type { MobileFilePreviewRouteParams } from './mobile-file-preview-route'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'
import type { selectOpenedSessionFileTab } from '../../source-control/review/diff-state/select-opened-session-file-tab'

type HeaderClient =
  | (MobileFilePreviewRpcSender & Parameters<typeof selectOpenedSessionFileTab>[0])
  | null

export function MobileFilePreviewHeader({
  previewParams,
  client,
  previewSource,
  displayPath,
  title,
  worktreeLabel,
  mediaNav,
  preview,
  previewMode,
  onPreviewModeChange,
  editing,
  canEdit,
  canSave,
  saving,
  hasConflict,
  isArtifact,
  draftContent,
  hasUnsavedDraft,
  onBack,
  onStartEdit,
  onSave,
  showToast
}: {
  previewParams: MobileFilePreviewRouteParams | null
  client: HeaderClient
  previewSource: MobileFilePreviewSource | null
  displayPath: string
  title: string
  worktreeLabel: string
  mediaNav: PreviewMediaNavigation | null
  preview: MobileFilePreviewResult
  previewMode: MobilePreviewMode
  onPreviewModeChange: (mode: MobilePreviewMode) => void
  editing: boolean
  canEdit: boolean
  canSave: boolean
  saving: boolean
  hasConflict: boolean
  isArtifact: boolean
  draftContent: string
  hasUnsavedDraft: boolean
  onBack: () => void
  onStartEdit: () => void
  onSave: () => void
  showToast: (message: string) => void
}): React.JSX.Element {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const previewSwitch = previewSourceSwitchLabels(preview, editing, t)
  const subtitle = previewParams
    ? mediaNav
      ? `${mediaNav.positionLabel} · ${worktreeLabel}`
      : worktreeLabel
    : undefined
  return (
    <SafeAreaView style={styles.header} edges={['top']}>
      <NavBar
        leading={
          <NavBarButton
            icon={ChevronLeft}
            onPress={onBack}
            accessibilityLabel={t('files.filePreviewScreen.backToFiles', 'Back to files')}
          />
        }
        title={title || t('files.filePreviewScreen.title', 'Preview')}
        fileTitle
        subtitle={subtitle}
        trailing={
          <>
            {editing ? (
              <NavBarButton
                icon={Save}
                onPress={onSave}
                disabled={!canSave || saving || hasConflict}
                accessibilityLabel={
                  isArtifact
                    ? t('files.filePreviewScreen.saveArtifact', 'Save terminal artifact')
                    : t('files.filePreviewScreen.saveFile', 'Save file')
                }
              />
            ) : canEdit ? (
              <NavBarButton
                icon={Pencil}
                onPress={onStartEdit}
                accessibilityLabel={t('files.filePreviewScreen.editFile', 'Edit file')}
              />
            ) : null}
            {previewParams ? (
              <MobileFilePreviewMoreButton
                params={previewParams}
                client={client}
                source={previewSource}
                path={displayPath}
                name={title}
                preview={preview}
                draft={editing ? draftContent : null}
                unsaved={hasUnsavedDraft}
                showToast={showToast}
              />
            ) : null}
          </>
        }
        accessory={
          previewSwitch ? (
            <MobilePreviewSourceTabs
              mode={previewMode}
              onModeChange={onPreviewModeChange}
              {...previewSwitch}
            />
          ) : null
        }
      />
    </SafeAreaView>
  )
}
