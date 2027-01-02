import type { ReactNode } from 'react'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, Download } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { TransientToast } from '../../components/feedback/TransientToast'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { MobileFilePreviewShareStatus } from '../preview/MobileFilePreviewShareStatus'
import type { MobileFilePreviewShare } from '../preview/use-mobile-file-preview-share'

export function MobileChatAttachmentFileScaffold({
  title,
  subtitle,
  onBack,
  saveToDevice,
  toast,
  children
}: {
  title: string
  subtitle: string
  onBack: () => void
  saveToDevice: MobileFilePreviewShare | null
  toast: string | null
  children: ReactNode
}) {
  const styles = useThemedStyles(chatAttachmentPreviewStylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  return (
    <SafeAreaView edges={['bottom']} style={styles.container}>
      <SafeAreaView edges={['top']} style={styles.header}>
        <NavBar
          leading={
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={onBack}
            />
          }
          title={title}
          subtitle={subtitle}
          trailing={
            saveToDevice ? (
              <NavBarButton
                icon={Download}
                disabled={saveToDevice.busy}
                accessibilityLabel={t('files.filePreviewSave.saveToDevice', 'Save to device')}
                onPress={saveToDevice.onPress}
              />
            ) : null
          }
        />
      </SafeAreaView>
      {saveToDevice ? <MobileFilePreviewShareStatus mode="save" {...saveToDevice} /> : null}
      {children}
      <TransientToast message={toast} bottomInset={insets.bottom} />
    </SafeAreaView>
  )
}
