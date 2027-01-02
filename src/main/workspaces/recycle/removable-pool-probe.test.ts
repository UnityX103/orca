import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireExternalPoolWriterLock,
  RemovableVolumeAdmissionGate,
  runWithRemovablePoolLockStage
} from './removable-pool-admission'
import {
  REMOVABLE_POOL_MARKER_FILE,
  bindRemovablePoolRoot,
  generateRemovablePoolOwnerToken,
  parseDiskutilInfoPlist,
  probeDiskutilVolumeInfo,
  probeRemovablePoolRoot,
  RemovablePoolVolumeMonitor,
  type DiskutilVolumeInfo
} from './removable-pool-probe'
import { addLockedRemovableWorktree } from './removable-pool-lock'
import {
  pinRemovableRecycleCheckout,
  recycleGit,
  verifyRemovableRecycleCheckout
} from './worktree-recycle-git'
import {
  clearExternalJournalCacheForTests,
  withExternalRecycleJournal
} from './worktree-recycle-external-journal'

const tempDirs: string[] = []
const attachedDisks: string[] = []

async function detachDiskImage(device: string): Promise<void> {
  await runProcess({
    program: '/usr/bin/hdiutil',
    args: ['detach', '-force', device],
    timeoutMs: 15_000,
    terminationBarrier: 'wait-for-posix-group'
  }).catch(() => undefined)
}

async function attachDiskImage(dmgPath: string, mountPoint: string): Promise<string> {
  const attached = await runProcess({
    program: '/usr/bin/hdiutil',
    args: ['attach', '-nobrowse', '-mountpoint', mountPoint, dmgPath],
    timeoutMs: 20_000,
    terminationBarrier: 'wait-for-posix-group'
  })
  if (attached.code !== 0) {
    throw new Error(`hdiutil attach failed: ${attached.stderr}`)
  }
  const device = attached.stdout.trim().split(/\s+/)[0]
  if (!device) {
    throw new Error(`Could not parse attached disk device from: ${attached.stdout}`)
  }
  attachedDisks.push(device)
  return device
}

async function createDiskImage(args: {
  dmgPath: string
  fs: 'APFS' | 'ExFAT'
  volname: string
}): Promise<void> {
  const created = await runProcess({
    program: '/usr/bin/hdiutil',
    args: ['create', '-size', '24m', '-fs', args.fs, '-volname', args.volname, '-ov', args.dmgPath],
    timeoutMs: 30_000,
    terminationBarrier: 'wait-for-posix-group'
  })
  if (created.code !== 0) {
    throw new Error(`hdiutil create failed: ${created.stderr}`)
  }
}

afterEach(async () => {
  clearExternalJournalCacheForTests()
  while (attachedDisks.length > 0) {
    const dev = attachedDisks.pop()!
    await detachDiskImage(dev)
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function fakeApfsDiskutil(mountPoint: string, volumeUuid: string): DiskutilVolumeInfo {
  return {
    deviceIdentifier: 'disk99s1',
    volumeName: 'TestDisk',
    volumeUuid,
    mountPoint,
    filesystemType: 'apfs',
    filesystemName: 'APFS',
    isApfs: true,
    isInternal: false,
    isRemovableOrExternal: true,
    ejectable: true,
    writable: true
  }
}

describe('removable APFS volume probe, diskutil plist, state machine, and admission leases', () => {
  it('parses macOS diskutil info -plist accurately for APFS vs exFAT and decodes Unicode/spaces', () => {
    const apfsXml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>APFSPhysicalStores</key><array><dict><key>DeviceIdentifier</key><string>disk0s2</string></dict></array>
  <key>DeviceIdentifier</key><string>disk7s1</string>
  <key>FilesystemType</key><string>apfs</string>
  <key>FilesystemName</key><string>APFS</string>
  <key>Internal</key><false/>
  <key>RemovableMediaOrExternalDevice</key><true/>
  <key>Ejectable</key><true/>
  <key>WritableVolume</key><true/>
  <key>WritableMedia</key><true/>
  <key>MountPoint</key><string>/Volumes/Work &amp; 空间 Café</string>
  <key>VolumeName</key><string>Work &amp; 空间 Café</string>
  <key>VolumeUUID</key><string>aa11bb22-cc33-44dd-88ee-001122334455</string>
</dict></plist>`
    const apfs = parseDiskutilInfoPlist(apfsXml)
    expect(apfs).toEqual({
      deviceIdentifier: 'disk7s1',
      volumeName: 'Work & 空间 Café',
      volumeUuid: 'AA11BB22-CC33-44DD-88EE-001122334455',
      mountPoint: '/Volumes/Work & 空间 Café',
      filesystemType: 'apfs',
      filesystemName: 'APFS',
      isApfs: true,
      isInternal: false,
      isRemovableOrExternal: true,
      ejectable: true,
      writable: true
    })

    const exfatXml = apfsXml
      .replace('<string>apfs</string>', '<string>exfat</string>')
      .replace('<string>APFS</string>', '<string>ExFAT</string>')
    const exfat = parseDiskutilInfoPlist(exfatXml)
    expect(exfat?.isApfs).toBe(false)
    expect(exfat?.filesystemType).toBe('exfat')
  })

  it('rejects non-APFS, wrong UUID, renamed mount, copied marker, symlink marker, and empty /Volumes shell', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'orca-probe-unit-')))
    tempDirs.push(base)
    const mountPath = join(base, 'Mount Space 空间')
    const rootPath = join(mountPath, 'Pool Root Café')
    const siblingRoot = join(mountPath, 'Copied Pool')
    await mkdir(rootPath, { recursive: true })
    await mkdir(siblingRoot, { recursive: true })

    const ownerToken = generateRemovablePoolOwnerToken()
    const uuid = '11112222-3333-4444-8888-9999AAAABBBB'
    const bound = await bindRemovablePoolRoot({
      poolId: 'pool-u1',
      repoId: 'repo-1',
      repoPath: join(base, 'repo'),
      commonDirPath: join(base, 'repo/.git'),
      commonDirIdentity: 'common-1',
      localFallbackRoot: join(base, 'local-pool'),
      mountPath,
      rootPath,
      ownerToken,
      platform: 'darwin',
      diskutilRunner: async () => fakeApfsDiskutil(mountPath, uuid)
    })

    // 1. Valid APFS + Unicode/space path + case-folded spelling -> online.
    const ok = await probeRemovablePoolRoot({
      externalPool: bound.settings,
      repoId: 'repo-1',
      ownerToken,
      commonDirIdentity: 'common-1',
      platform: 'darwin',
      diskutilRunner: async () => fakeApfsDiskutil(mountPath, uuid)
    })
    expect(ok.status).toBe('online')

    // 2. Non-APFS filesystem rejected.
    const nonApfs = await probeRemovablePoolRoot({
      externalPool: bound.settings,
      repoId: 'repo-1',
      ownerToken,
      commonDirIdentity: 'common-1',
      platform: 'darwin',
      diskutilRunner: async () => ({
        ...fakeApfsDiskutil(mountPath, uuid),
        filesystemType: 'exfat',
        filesystemName: 'ExFAT',
        isApfs: false
      })
    })
    expect(nonApfs).toMatchObject({ status: 'blocked', code: 'unsupported-filesystem' })

    // 3. Same-name wrong disk (UUID mismatch) rejected.
    const wrongDisk = await probeRemovablePoolRoot({
      externalPool: bound.settings,
      repoId: 'repo-1',
      ownerToken,
      commonDirIdentity: 'common-1',
      platform: 'darwin',
      diskutilRunner: async () =>
        fakeApfsDiskutil(mountPath, 'FFFFFFFF-0000-4000-8000-000000000000')
    })
    expect(wrongDisk).toMatchObject({ status: 'blocked', code: 'volume-uuid-mismatch' })

    // 4. Auto-remounted renamed mount point ("Mount Space 空间 1") rejected.
    const renamedMount = await probeRemovablePoolRoot({
      externalPool: bound.settings,
      repoId: 'repo-1',
      ownerToken,
      commonDirIdentity: 'common-1',
      platform: 'darwin',
      diskutilRunner: async () => fakeApfsDiskutil(`${mountPath} 1`, uuid)
    })
    expect(renamedMount).toMatchObject({ status: 'blocked', code: 'mount-path-mismatch' })

    // 5. Copied marker in a different directory rejected via rootFileId / rootBirthNs mismatch.
    const rawMarker = await readFile(join(rootPath, REMOVABLE_POOL_MARKER_FILE), 'utf8')
    await writeFile(join(siblingRoot, REMOVABLE_POOL_MARKER_FILE), rawMarker)
    const copiedMarker = await probeRemovablePoolRoot({
      externalPool: { ...bound.settings, rootPath: siblingRoot },
      repoId: 'repo-1',
      ownerToken,
      commonDirIdentity: 'common-1',
      platform: 'darwin',
      diskutilRunner: async () => fakeApfsDiskutil(mountPath, uuid)
    })
    expect(copiedMarker).toMatchObject({ status: 'blocked', code: 'root-identity-mismatch' })

    // 6. Symlink marker rejected.
    const externalMarkerTarget = join(base, 'outside-marker.json')
    await writeFile(externalMarkerTarget, rawMarker)
    await rm(join(rootPath, REMOVABLE_POOL_MARKER_FILE))
    await symlink(externalMarkerTarget, join(rootPath, REMOVABLE_POOL_MARKER_FILE))
    const symlinkMarker = await probeRemovablePoolRoot({
      externalPool: bound.settings,
      repoId: 'repo-1',
      ownerToken,
      commonDirIdentity: 'common-1',
      platform: 'darwin',
      diskutilRunner: async () => fakeApfsDiskutil(mountPath, uuid)
    })
    expect(symlinkMarker).toMatchObject({ status: 'blocked', code: 'marker-symlink' })

    // 7. Non-existent /Volumes path reports absent and never creates shell directories.
    const missingVolumes = await probeRemovablePoolRoot({
      externalPool: {
        ...bound.settings,
        mountPath: '/Volumes/OrcaNonExistentVolumeShellTest',
        rootPath: '/Volumes/OrcaNonExistentVolumeShellTest/pool'
      },
      repoId: 'repo-1',
      ownerToken,
      commonDirIdentity: 'common-1',
      platform: 'darwin',
      diskutilRunner: async () => null
    })
    expect(missingVolumes.status).toBe('absent')
  })

  it('manages state machine epochs, discards stale probes, enforces drain/lock ordering, and rejects concurrent writers', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'orca-admission-')))
    tempDirs.push(base)
    const gate = new RemovableVolumeAdmissionGate('VOL-EPOCH-TEST')

    let resolveStaleProbe!: (value: { status: 'online' } & Record<string, unknown>) => void
    let callCount = 0
    const invalidatedEpochs: number[] = []
    const monitor = new RemovablePoolVolumeMonitor({
      volumeKey: 'VOL-EPOCH-TEST',
      rootPath: base,
      gate,
      onEpochInvalidated: (epoch) => invalidatedEpochs.push(epoch),
      probeFn: async () => {
        callCount += 1
        if (callCount === 1) {
          return {
            status: 'online',
            diskutil: fakeApfsDiskutil(base, 'VOL-EPOCH-TEST'),
            rootDev: 10n,
            rootFileId: '1',
            rootBirthNs: '1',
            physicalMountPath: base,
            physicalRootPath: base,
            marker: {
              version: 1,
              poolId: 'p1',
              volumeUuid: 'VOL-EPOCH-TEST',
              repoId: 'r1',
              ownerToken: 'a'.repeat(32),
              commonDirIdentity: 'c1',
              commonDirPath: '/tmp/c1',
              createdAt: 1
            }
          }
        }
        return new Promise((resolve) => {
          resolveStaleProbe = resolve as typeof resolveStaleProbe
        })
      }
    })

    const first = await monitor.probe()
    expect(first.state).toBe('online')
    expect(first.mountEpoch).toBe(1)

    const lease = gate.acquireLease(first.mountEpoch, 'op-inflight')
    expect(lease.isValid()).toBe(true)

    // Start a second probe, then immediately mark departed while it is in flight.
    const inFlight = monitor.probe()
    monitor.markDeparted('unplugged')
    expect(lease.isValid()).toBe(false)
    expect(monitor.getSnapshot().state).toBe('absent')
    expect(monitor.getSnapshot().mountEpoch).toBe(2)

    // Late resolution from epoch 1 must be discarded and must NOT re-open admission.
    resolveStaleProbe({
      status: 'online',
      diskutil: fakeApfsDiskutil(base, 'VOL-EPOCH-TEST'),
      rootDev: 10n,
      rootFileId: '1',
      rootBirthNs: '1',
      physicalMountPath: base,
      physicalRootPath: base,
      marker: {
        version: 1,
        poolId: 'p1',
        volumeUuid: 'VOL-EPOCH-TEST',
        repoId: 'r1',
        ownerToken: 'a'.repeat(32),
        commonDirIdentity: 'c1',
        commonDirPath: '/tmp/c1',
        createdAt: 1
      }
    })
    await inFlight
    expect(monitor.getSnapshot().state).toBe('absent')
    expect(gate.isOpen()).toBe(false)
    lease.release()

    // Lock ordering: drain inside journal-serial and nested journal-serial are both forbidden.
    await expect(
      withExternalRecycleJournal(base, async () => {
        await gate.drain({ timeoutMs: 50 })
      })
    ).rejects.toThrow(/Lock ordering violation/)

    await expect(
      withExternalRecycleJournal(base, async () => {
        await withExternalRecycleJournal(base, async () => undefined)
      })
    ).rejects.toThrow(/nested journal-serial/)

    await expect(
      runWithRemovablePoolLockStage('git-or-delete-guard', async () =>
        runWithRemovablePoolLockStage('volume-admission', async () => undefined)
      )
    ).rejects.toThrow(/Lock ordering violation/)

    // Drain waits outside queue for in-flight lease and permits operationId-bound finalization.
    gate.openAdmission(gate.getEpoch())
    const liveLease = gate.acquireLease(gate.getEpoch(), 'op-live')
    let unmounted = false
    const drainPromise = monitor.beginDrainAndUnmount({
      timeoutMs: 2_000,
      unmount: async () => {
        unmounted = true
      }
    })
    expect(gate.isOpen()).toBe(false)
    expect(gate.isDraining()).toBe(true)
    expect(() => gate.acquireLease(gate.getEpoch(), 'op-new')).toThrow(/closed/)

    const revokePermit = gate.registerDrainPermit('op-cleanup')
    const cleanupLease = gate.acquireDrainFinalizationLease('op-cleanup')
    expect(cleanupLease.kind).toBe('drain-finalization')
    liveLease.release()
    cleanupLease.release()
    revokePermit()

    const drained = await drainPromise
    expect(drained.drained).toBe(true)
    expect(unmounted).toBe(true)
    expect(monitor.getSnapshot().state).toBe('absent')
    expect(invalidatedEpochs.length).toBeGreaterThanOrEqual(2)

    // Single-writer exclusive lock rejects concurrent writers.
    const lock1 = await acquireExternalPoolWriterLock({
      rootPath: base,
      poolId: 'p1',
      ownerToken: 'owner-a'
    })
    await expect(
      acquireExternalPoolWriterLock({
        rootPath: base,
        poolId: 'p1',
        ownerToken: 'owner-b'
      })
    ).rejects.toThrow(/external_pool_writer_conflict/)
    await lock1.release()
    monitor.dispose()
  })

  it.skipIf(process.platform !== 'darwin')(
    'verifies real macOS APFS vs ExFAT hdiutil disk images and proves cross-remount identity across dev changes',
    async () => {
      const base = await realpath(await mkdtemp(join(tmpdir(), 'orca-hdiutil-')))
      tempDirs.push(base)

      // 1. Real ExFAT image must be rejected by real diskutil probe.
      const exfatDmg = join(base, 'exfat.dmg')
      const exfatMount = join(base, 'mnt-exfat')
      await mkdir(exfatMount)
      await createDiskImage({ dmgPath: exfatDmg, fs: 'ExFAT', volname: 'OrcaExFAT' })
      const exfatDev = await attachDiskImage(exfatDmg, exfatMount)
      const exfatPoolRoot = join(exfatMount, 'pool')
      await mkdir(exfatPoolRoot)
      const exfatInfo = await probeDiskutilVolumeInfo(exfatPoolRoot)
      expect(exfatInfo?.isApfs).toBe(false)
      await expect(
        bindRemovablePoolRoot({
          poolId: 'pool-exfat',
          repoId: 'repo-1',
          repoPath: join(base, 'repo'),
          commonDirPath: join(base, 'repo/.git'),
          commonDirIdentity: 'c1',
          localFallbackRoot: join(base, 'local-pool'),
          mountPath: exfatMount,
          rootPath: exfatPoolRoot,
          ownerToken: generateRemovablePoolOwnerToken()
        })
      ).rejects.toThrow(/Only macOS APFS/)
      await detachDiskImage(exfatDev)
      attachedDisks.pop()

      // 2. Real APFS image with spaces & Unicode accepted, pinned, detached, remounted, and cross-mount proven.
      const repoPath = join(base, 'repo')
      await mkdir(repoPath)
      await recycleGit(repoPath, ['init', '-b', 'main'])
      await recycleGit(repoPath, ['config', 'user.name', 'Test'])
      await recycleGit(repoPath, ['config', 'user.email', 'test@example.test'])
      await writeFile(join(repoPath, 'README.md'), 'hello\n')
      await recycleGit(repoPath, ['add', '.'])
      await recycleGit(repoPath, ['commit', '-m', 'init'])
      const baseHead = (await recycleGit(repoPath, ['rev-parse', 'HEAD'])).stdout.trim()

      const apfsDmg = join(base, 'apfs.dmg')
      const apfsMount = join(base, 'mnt APFS 空间')
      await mkdir(apfsMount)
      await createDiskImage({ dmgPath: apfsDmg, fs: 'APFS', volname: 'OrcaAPFS' })
      const apfsDev1 = await attachDiskImage(apfsDmg, apfsMount)
      const apfsPoolRoot = join(apfsMount, 'Pool Café')
      await mkdir(apfsPoolRoot)

      const ownerToken = generateRemovablePoolOwnerToken()
      const bound = await bindRemovablePoolRoot({
        poolId: 'pool-apfs',
        repoId: 'repo-1',
        repoPath,
        commonDirPath: join(repoPath, '.git'),
        commonDirIdentity: 'common-apfs',
        localFallbackRoot: join(base, 'local-pool'),
        mountPath: apfsMount,
        rootPath: apfsPoolRoot,
        ownerToken
      })
      expect(bound.diskutil.isApfs).toBe(true)

      const checkoutPath = join(apfsPoolRoot, 'slot-1')
      const { lockReason } = await addLockedRemovableWorktree({
        repoPath,
        worktreePath: checkoutPath,
        branch: 'feat/apfs-slot',
        startPoint: 'main',
        poolId: bound.settings.poolId,
        slotId: 'slot-1'
      })
      const pinned = await pinRemovableRecycleCheckout({
        repoPath,
        rootPath: apfsPoolRoot,
        checkoutPath,
        expectedLockReason: lockReason
      })

      // Detach APFS volume, then re-attach it so macOS assigns a fresh device number (`dev`).
      await detachDiskImage(apfsDev1)
      attachedDisks.pop()
      const absentProbe = await probeRemovablePoolRoot({
        externalPool: bound.settings,
        repoId: 'repo-1',
        ownerToken,
        commonDirIdentity: 'common-apfs'
      })
      expect(absentProbe.status).toBe('absent')

      await attachDiskImage(apfsDmg, apfsMount)
      const onlineAgain = await probeRemovablePoolRoot({
        externalPool: bound.settings,
        repoId: 'repo-1',
        ownerToken,
        commonDirIdentity: 'common-apfs'
      })
      expect(onlineAgain.status).toBe('online')

      const verified = await verifyRemovableRecycleCheckout({
        repoPath,
        rootPath: apfsPoolRoot,
        checkoutPath,
        adminPath: pinned.checkout.admin,
        volumeUuid: bound.settings.volumeUuid,
        expectedVolumeUuid: bound.settings.volumeUuid,
        ownerToken,
        expectedOwnerToken: ownerToken,
        expectedRootFileId: bound.settings.rootFileId,
        expectedRootBirthNs: bound.settings.rootBirthNs,
        expectedProof: pinned.checkout.stableProof,
        expectedGit: { branch: 'refs/heads/feat/apfs-slot', allowedHeads: [baseHead] },
        mountEpoch: 2,
        previousDevSnapshot: pinned.checkout.currentDev + 1n
      })
      expect(verified.mountEpoch).toBe(2)
      expect(verified.devChanged).toBe(true)
      expect(verified.head).toBe(baseHead)
    },
    60_000
  )
})
