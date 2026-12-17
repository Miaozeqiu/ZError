# 视频停滞与恢复

1. 先核对课程、课时、页签和具体视频。找不到指定视频时重新定位，不改播当前条。原生播放器可用目标视频所在 frame 的 video ref 播放。
2. 点击后仍暂停或时间不走时，不连续点击或遍历播放按钮。检查所在 frame 的文档 readyState，以及视频的 error、networkState、readyState、paused、ended 和 currentTime。必要时短等后再次读取，比较时间是否推进。
3. 正常播放或已结束时不刷新。文档还在 loading，或媒体无错误、readyState < 3 且 networkState=2 时，先等待加载。单独的 networkState=2 不能证明加载失败。
4. 仅当媒体明确报加载错误，或页面已加载、视频不再加载且重试播放仍无进度时，才用 `browser_reload` 刷新一次。用 `browser_get_page` 重新定位原视频和页签，用新 ref 播放。仍失败就报告实际错误，不循环刷新或擅自跳过。
5. 确认时间推进后用 `browser_watch`。已有站点监控时不重复登记，用 `browser_finish(watching)` 等待事件。恢复时核对事件对应的视频和剩余任务。上一条视频的完成事件不能证明本条已结束，同节一条视频结束也不能证明整节完成。
