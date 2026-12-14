import {
  createContext,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import {
  MobileViewerImageSet,
  type RegisteredViewerImage
} from '../../session/native-chat/transcript/message-actions/mobile-native-chat-image-set'
import { MobileImageViewer } from '../media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../session/native-chat/visual/MobileImageViewerActions'
import { recomputeOn } from '../../hooks/recompute-on'

type GalleryImage = { id: number; uri: string; label: string }

export type MobileMarkdownImageGallery = {
  openImage: (image: GalleryImage) => void
  registerImage: (entry: RegisteredViewerImage) => void
  unregisterImage: (id: number) => void
}

const MobileMarkdownImageGalleryContext = createContext<MobileMarkdownImageGallery | null>(null)

export function useMobileMarkdownImageGallery(): MobileMarkdownImageGallery | null {
  return useContext(MobileMarkdownImageGalleryContext)
}

export function MobileMarkdownImageGalleryProvider({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  const [imageSet] = useState(() => new MobileViewerImageSet())
  const [opened, setOpened] = useState<GalleryImage | null>(null)
  const gallery = useMemo<MobileMarkdownImageGallery>(
    () => ({
      openImage: setOpened,
      registerImage: (entry) => imageSet.upsert(entry),
      unregisterImage: (id) => imageSet.remove(id)
    }),
    [imageSet]
  )
  return (
    <MobileMarkdownImageGalleryContext.Provider value={gallery}>
      {children}
      {opened ? (
        <MarkdownImageGalleryViewer
          image={opened}
          imageSet={imageSet}
          onSelect={setOpened}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </MobileMarkdownImageGalleryContext.Provider>
  )
}

function MarkdownImageGalleryViewer({
  image,
  imageSet,
  onSelect,
  onClose
}: {
  image: GalleryImage
  imageSet: MobileViewerImageSet
  onSelect: (next: GalleryImage) => void
  onClose: () => void
}): React.JSX.Element {
  const version = useSyncExternalStore(imageSet.subscribe, imageSet.getVersion)
  const step = useMemo(
    () => recomputeOn([version], () => imageSet.neighborsOf(image.id)),
    [image.id, imageSet, version]
  )
  const current = step.current ?? image
  const many = step.total > 1
  return (
    <MobileImageViewer
      uri={current.uri}
      label={current.label}
      actions={MobileImageViewerActions}
      onClose={onClose}
      {...(many
        ? {
            onPrevious: step.previous
              ? () =>
                  onSelect({
                    id: step.previous!.id,
                    uri: step.previous!.uri,
                    label: step.previous!.label
                  })
              : null,
            onNext: step.next
              ? () =>
                  onSelect({
                    id: step.next!.id,
                    uri: step.next!.uri,
                    label: step.next!.label
                  })
              : null
          }
        : {})}
    />
  )
}
