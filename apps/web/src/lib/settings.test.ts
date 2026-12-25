import { describe, expect, it } from 'vitest'

import { registrationPrerequisitesOf } from './settings'

describe('自助注册的前置条件', () => {
  it('开关关闭时注册不开放，登记 self_registration_disabled', () => {
    const result = registrationPrerequisitesOf({ enabled: false, emailChannel: true, smsChannel: true, inviteCodeSet: true })
    expect(result).toMatchObject({ open: false, inviteRequired: false, blockers: ['self_registration_disabled'], termsUrl: '/terms' })
    expect(result.termsVersion).toMatch(/^\d{4}-\d{2}$/)
  })

  it('开关打开但邮件与短信通道都不可用时注册不开放，登记 channels_missing', () => {
    const result = registrationPrerequisitesOf({ enabled: true, emailChannel: false, smsChannel: false, inviteCodeSet: false })
    expect(result).toMatchObject({ open: false, blockers: ['channels_missing'], inviteRequired: false })
  })

  it('任一通道可用且开关打开时注册开放；邀请码设置后要求填写', () => {
    expect(registrationPrerequisitesOf({ enabled: true, emailChannel: true, smsChannel: false, inviteCodeSet: false })).toMatchObject({
      open: true,
      blockers: [],
      inviteRequired: false,
    })
    expect(registrationPrerequisitesOf({ enabled: true, emailChannel: false, smsChannel: true, inviteCodeSet: true })).toMatchObject({
      open: true,
      blockers: [],
      inviteRequired: true,
    })
  })
})
