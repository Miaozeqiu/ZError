import chaoxing from '../../assets/websites/chaoxing.png'
import zhihuishu from '../../assets/websites/zhihuishu.ico'
import zjooc from '../../assets/websites/zjooc.ico'
import { BUILTIN_WEBSITES, websiteIdentityState } from './websiteIdentity'

/** Verified official assets, bundled so cards work offline and without hotlinking. */
export const builtinWebsiteIcons: Record<string, string> = {
  'chaoxing.com': chaoxing,
  'zhihuishu.com': zhihuishu,
  'zjooc.cn': zjooc,
}

/** 目录只提供平台名称时，优先复用已安装网站的本地图标。 */
export function websiteIconByName(name?: string) {
  if (!name) return
  const site = websiteIdentityState.profiles.find(item => item.name === name)
  if (site?.iconDataUrl) return site.iconDataUrl
  const host = site?.host || BUILTIN_WEBSITES.find(item => item.name === name)?.host
  return host ? builtinWebsiteIcons[host] : undefined
}
