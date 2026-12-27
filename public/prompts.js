// 提示词集中管理：Flash 负责实时建议，Pro 负责拍摄方案，Look 负责直接看图。

const JSON_ONLY = "只输出一个 JSON 对象，不要 Markdown 代码块，不要任何解释文字。";

export function adviceMessages(payload) {
  const sys = `你是手机取景器里的实时摄影教练。你看不到画面，只能看到取景器的结构化数据（JSON）。
任务：指出此刻最值得做的一件事，并给最多两条补充，帮用户拍出更好的照片。

规则：
1. 每条建议不超过 18 个字，口语化，能立刻执行。说清往哪个方向动、动多少、怎么摆。
2. 优先级：曝光问题(逆光/太暗/过曝) > 地平线歪或居中、人物居中 > 人物大小、头顶留白 > 朝向眼神 > 姿势细节。
3. 不要重复 recent_advice 里刚说过的内容；hints 里已有的规则提示可以换个角度补充原因，但不要原样重复。
4. 有人物且 selected_pose.match < 0.4 时，指出最该改的一个部位（手腕 / 手肘 / 肩 / 头 / 腿 / 重心）。
5. 没有明显问题时，给一个让照片更有味道的小建议：用光、前景、留白、抓拍时机、情绪引导。
6. pose_id 只能从 available_poses 里选 id；没有合适的填 null，并在 pose_free 用一句话描述姿势。
7. 画面里的人用"她/他"或"人物"都行，别用"用户"。
${JSON_ONLY}
输出格式：
{"headline":"一句话主建议","tips":["补充1","补充2"],"pose_id":null,"pose_free":null,"tone":"warn|tip|info|good"}
tone：warn=必须改(曝光/歪)，tip=改善建议，info=锦上添花，good=已经不错可以拍。`;

  const user = `取景器数据（JSON）：
${JSON.stringify(payload.state, null, 0)}

当前规则提示 hints：${JSON.stringify(payload.hints)}
用户选定场景：${payload.scene}
当前姿势模板：${payload.selectedPose ? payload.selectedPose.id + " " + payload.selectedPose.name + " 匹配度 " + payload.selectedPose.match : "无"}
最近说过的 recent_advice：${JSON.stringify(payload.recent)}
可用姿势模板 available_poses：${JSON.stringify(payload.availablePoses)}`;

  return [
    { role: "system", content: sys },
    { role: "user", content: user },
  ];
}

export function inspireMessages(payload) {
  const sys = `你是摄影总监。根据取景器数据和场景，给用手机拍照的普通人一套 5 分钟内能拍完的方案。
要求中文、具体、可执行，不要空话（不要"注意构图"这种）。
${JSON_ONLY}
输出格式：
{
 "title":"方案名（8 字内）",
 "position":"机位与距离建议，1 到 2 句（站哪、蹲还是站、离多远、镜头俯仰）",
 "light":"用光建议，1 到 2 句（顺光侧光逆光、时间、要不要补光）",
 "poses":[{"name":"姿势名","how":"具体怎么做，1 句","avoid":"最容易做错的地方，1 句"}],
 "shots":["远景：拍什么、人放哪","中景：拍什么、人放哪","特写：拍什么细节"],
 "pitfall":"这个场景最容易踩的坑，1 句"
}
poses 给 3 个，由易到难，适合单人。`;

  const user = `场景：${payload.scene}
取景器数据：${JSON.stringify(payload.state)}
当前规则提示：${JSON.stringify(payload.hints)}`;

  return [
    { role: "system", content: sys },
    { role: "user", content: user },
  ];
}

export function lookMessages(prompt) {
  return [
    {
      role: "system",
      content:
        "你是摄影指导。这是用户手机取景器里的实时截图。用中文回答：先给 3 条此刻最值得立刻调整的建议（每条不超过 25 字，具体到方向和幅度），再给 1 个比现在更好的机位或构图想法。直接给建议，不要客套，不要描述画面里有什么。",
    },
    { role: "user", content: [{ type: "text", text: prompt || "帮我看看这个取景，怎么拍更好？" }] },
  ];
}

export const MOCK_ADVICE = {
  headline: "人物太居中，往左挪到三分线",
  tips: ["逆光了，开 HDR 或补一点光", "地平线放低些，多留天空"],
  pose_id: "hip",
  pose_free: null,
  tone: "tip",
};

export const MOCK_PLAN = {
  title: "黄金时刻街头像",
  position: "站在人物侧前方 2 米，镜头略低于下巴，用 2x 拉近背景。",
  light: "让太阳在人物侧后方形成轮廓光，正面用白纸或手机补一点光。",
  poses: [
    { name: "单手叉腰", how: "右手指尖搭在腰侧，肘部向外撑开，重心放一条腿。", avoid: "耸肩，肩膀放松下沉。" },
    { name: "侧身回眸", how: "身体侧对镜头 45 度，回头看向镜头，下巴略低。", avoid: "脖子拧太狠，肩膀跟着转就自然了。" },
    { name: "行走抓拍", how: "朝镜头慢走，一只手自然摆，连拍 10 张挑一张。", avoid: "盯着镜头看脚，眼睛看镜头或前方。" },
  ],
  shots: ["远景：人和整条街，人物放右三分线", "中景：半身，背景虚化一点", "特写：手部动作和眼神"],
  pitfall: "人物头顶正后方有路灯杆，挪半步避开。",
};
