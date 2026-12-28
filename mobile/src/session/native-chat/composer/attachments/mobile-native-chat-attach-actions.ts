import { Platform } from 'react-native'
import { Film, Image, Paperclip } from 'lucide-react-native'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import type { Translate } from '../../../../i18n/mobile-i18n'

// Dismiss native Modal sheets before opening native pickers; on web, keep synchronous user activation for <input type="file">.
export function mobileNativeChatAttachActions(args: {
  onPhotos: (() => void) | undefined
  onVideos?: (() => void) | undefined
  onFiles: (() => void) | undefined
  t: Translate
}): ActionSheetAction[] {
  const closeBeforePress = Platform.OS !== 'web'
  const actions: ActionSheetAction[] = []
  if (args.onPhotos) {
    actions.push({
      id: 'photos',
      label: args.t('session.nativeChatAttachActions.photos', 'Photos'),
      icon: Image,
      closeBeforePress,
      onPress: args.onPhotos
    })
  }
  if (args.onVideos) {
    actions.push({
      id: 'videos',
      label: args.t('session.nativeChatAttachActions.videos', 'Videos'),
      icon: Film,
      closeBeforePress,
      onPress: args.onVideos
    })
  }
  if (args.onFiles) {
    actions.push({
      id: 'files',
      label: args.t('session.nativeChatAttachActions.files', 'Files'),
      icon: Paperclip,
      closeBeforePress,
      onPress: args.onFiles
    })
  }
  return actions
}
