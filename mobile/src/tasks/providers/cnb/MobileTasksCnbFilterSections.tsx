import type { OptionPagerControls } from '../../../components/bottom-drawer/BottomDrawer'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import type { MobileTasksFilterPageKey } from '../../screen/mobile-tasks-filter-pages'
import { ChoiceSection, DrillGroup } from '../../screen/mobile-tasks-filter-sections'
import { cnbPresetOptions, selectMobileTasksCnbPreset } from './mobile-cnb-filter-options'

export function CnbSections({
  model,
  pager
}: {
  model: ConnectionPresentationModel
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const t = useMobileTranslation()
  return (
    <>
      <ChoiceSection
        title={t('tasks.filterSheet.which', 'Which')}
        options={cnbPresetOptions(t, model.cnbKind)}
        selected={model.cnbPreset}
        onSelect={(preset) => selectMobileTasksCnbPreset(model, preset)}
      />
      <DrillGroup
        pager={pager}
        rows={[
          {
            page: 'repos',
            title: t('tasks.filterSheet.repositories', 'Repositories'),
            value: model.repoPickerLabel
          },
          {
            page: 'sort',
            title: t('tasks.filterSheet.sort', 'Sort'),
            value: model.sortLabel
          }
        ]}
      />
    </>
  )
}
