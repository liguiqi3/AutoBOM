// 真实提供方之一：阿里云号码认证服务（Dypnsapi）的短信验证码。只有 config/messaging.json 把 sms.provider
// 选成 aliyun、并且签名、模板与访问密钥都齐了，才会走到这里；密钥只从环境变量读。
// 两种校验方式：服务端把验证码带回来（verificationMode = local，应用自己比对哈希），
// 或者不带回、由服务端校验（verificationMode = provider，消费时调 checkAliyunSmsCode）
import * as DypnsapiSDK from '@alicloud/dypnsapi20170525'
import {
  CheckSmsVerifyCodeRequest,
  SendSmsVerifyCodeRequest,
  type CheckSmsVerifyCodeResponse,
  type SendSmsVerifyCodeResponse,
} from '@alicloud/dypnsapi20170525'
import { Config } from '@alicloud/openapi-client'
import * as $Util from '@alicloud/tea-util'

import { type MessagingConfig, secretOf } from './config'

export type AliyunSmsSettings = MessagingConfig['sms']['aliyun']

type DypnsapiClient = {
  sendSmsVerifyCodeWithOptions: (request: SendSmsVerifyCodeRequest, runtime: $Util.RuntimeOptions) => Promise<SendSmsVerifyCodeResponse>
  checkSmsVerifyCodeWithOptions: (
    request: CheckSmsVerifyCodeRequest,
    runtime: $Util.RuntimeOptions,
  ) => Promise<CheckSmsVerifyCodeResponse>
}

type DypnsapiClientConstructor = new (config: Config) => DypnsapiClient

const dypnsapiModule = DypnsapiSDK as {
  default?: DypnsapiClientConstructor | { default?: DypnsapiClientConstructor }
}
const DypnsapiClientClass = (
  typeof dypnsapiModule.default === 'function' ? dypnsapiModule.default : dypnsapiModule.default?.default
) as DypnsapiClientConstructor

export type AliyunSmsSendPayload = {
  provider: 'mock' | 'aliyun'
  verificationMode: 'local' | 'provider'
  expiresInSeconds: number
  // 服务端把验证码带回来时有值
  verifyCode?: string
  body?: {
    success?: boolean
    code?: string
    message?: string
    requestId?: string
    model?: { bizId?: string; outId?: string; requestId?: string; hasVerifyCode: boolean }
  }
}

export type AliyunReadiness = { ok: true; accessKeyId: string; accessKeySecret: string } | { ok: false; missing: string[] }

// 签名、模板、访问密钥是否齐了（密钥只看环境变量里有没有，不读出来做展示）
export const aliyunReadiness = (settings: AliyunSmsSettings): AliyunReadiness => {
  const accessKeyId = secretOf(settings.accessKeyIdEnv)
  const accessKeySecret = secretOf(settings.accessKeySecretEnv)
  const missing = [
    ...(accessKeyId ? [] : [`环境变量 ${settings.accessKeyIdEnv}`]),
    ...(accessKeySecret ? [] : [`环境变量 ${settings.accessKeySecretEnv}`]),
    ...(settings.signName ? [] : ['sms.aliyun.signName']),
    ...(settings.templateCode ? [] : ['sms.aliyun.templateCode']),
  ]
  return missing.length || !accessKeyId || !accessKeySecret
    ? { ok: false, missing }
    : { ok: true, accessKeyId, accessKeySecret }
}

const createClient = (settings: AliyunSmsSettings, accessKeyId: string, accessKeySecret: string) => {
  const config = new Config({ accessKeyId, accessKeySecret })
  config.endpoint = settings.endpoint
  return new DypnsapiClientClass(config)
}

// true：接口响应里带回验证码（本机核对用）。生产环境必须保持 false
const shouldReturnVerifyCode = () => process.env.ALIYUN_SMS_RETURN_VERIFY_CODE === 'true'

// 模板参数：配置里写了原文就用它；否则验证码参数叫 code，分钟数按有效秒数换算
const buildTemplateParam = (sms: MessagingConfig['sms']) =>
  sms.aliyun.templateParam || JSON.stringify({ code: '##code##', min: String(Math.ceil(sms.codeSeconds / 60)) })

export const sendAliyunSmsCode = async (
  sms: MessagingConfig['sms'],
  credentials: { accessKeyId: string; accessKeySecret: string },
  phone: string,
): Promise<AliyunSmsSendPayload> => {
  const { aliyun: settings } = sms
  const client = createClient(settings, credentials.accessKeyId, credentials.accessKeySecret)
  const request = new SendSmsVerifyCodeRequest({
    signName: settings.signName,
    templateCode: settings.templateCode,
    phoneNumber: phone,
    templateParam: buildTemplateParam(sms),
    schemeName: settings.schemeName,
    countryCode: settings.countryCode,
    codeLength: 6,
    codeType: 1,
    duplicatePolicy: 1,
    returnVerifyCode: shouldReturnVerifyCode(),
    validTime: sms.codeSeconds,
  })

  const response = await client.sendSmsVerifyCodeWithOptions(request, new $Util.RuntimeOptions({}))
  const body = response.body
  if (body?.success === false || (body?.code && body.code !== 'OK')) {
    throw new Error(body.message || `阿里云短信发送失败：${body.code}`)
  }

  // 服务端带回了验证码：应用自己比对；没带回：消费时交给服务端校验
  const verifyCode = body?.model?.verifyCode
  return {
    provider: 'aliyun',
    verificationMode: verifyCode ? 'local' : 'provider',
    expiresInSeconds: sms.codeSeconds,
    verifyCode,
    body: {
      success: body?.success,
      code: body?.code,
      message: body?.message,
      requestId: body?.requestId,
      model: body?.model
        ? {
            bizId: body.model.bizId,
            outId: body.model.outId,
            requestId: body.model.requestId,
            hasVerifyCode: Boolean(body.model.verifyCode),
          }
        : undefined,
    },
  }
}

export const checkAliyunSmsCode = async (
  sms: MessagingConfig['sms'],
  credentials: { accessKeyId: string; accessKeySecret: string },
  phone: string,
  code: string,
) => {
  const { aliyun: settings } = sms
  const client = createClient(settings, credentials.accessKeyId, credentials.accessKeySecret)
  const request = new CheckSmsVerifyCodeRequest({
    phoneNumber: phone,
    verifyCode: code,
    schemeName: settings.schemeName,
    countryCode: settings.countryCode,
    caseAuthPolicy: 1,
  })
  const response = await client.checkSmsVerifyCodeWithOptions(request, new $Util.RuntimeOptions({}))
  const body = response.body
  const verifyResult = body?.model?.verifyResult

  return {
    passed: body?.success === true && verifyResult === 'PASS',
    providerPayload: {
      provider: 'aliyun',
      body: { success: body?.success, code: body?.code, message: body?.message, verifyResult },
    },
  }
}
