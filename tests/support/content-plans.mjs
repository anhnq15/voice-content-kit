// Answers of a fake Gateway for `durationPolicy: content`: every builder gives the same number of points,
// scenes, words and seconds in the shape its format asks for.

/** Twelve separate facts; `facts.slice(0, n).join(' ')` is a source with exactly n of them. */
export const facts = [
  'OpenAI phát hành mô hình Foo 2 vào thứ ba tuần trước cho mọi tài khoản.',
  'Giá dịch vụ giảm còn 0.15 USD cho mỗi triệu token đầu vào.',
  'Nhóm kỹ sư tại Shopify thử công cụ trong ba tuần liên tiếp trước ngày ra mắt.',
  'Bộ nhớ đệm mới giữ được 128 nghìn ký tự của cuộc trò chuyện dài.',
  'Tốc độ sinh mã tăng 40% khi chạy trên cụm máy chủ tại Singapore.',
  'Tài liệu hướng dẫn di chuyển liệt kê 17 thay đổi phá vỡ tương thích ngược.',
  'Khách hàng doanh nghiệp nhận bản vá bảo mật SOC2 sớm hơn hai tháng.',
  'Cộng đồng GitHub báo cáo 93 lỗi trong bảy ngày đầu thử nghiệm công khai.',
  'Ứng dụng di động hỗ trợ tiếng Việt từ phiên bản 5.4 trở đi.',
  'Chính sách lưu dữ liệu xóa nhật ký sau 30 ngày theo mặc định.',
  'Đối tác Cloudflare phân phối bản sao tới 300 thành phố toàn cầu.',
  'Lộ trình quý sau bổ sung chế độ ngoại tuyến dành cho Raspberry Pi.',
];

/** Digits as letters a to j, so a made-up word or the length marker is read as one word, not as a number. */
const lettered = (value) => String(value).replace(/\d/gu, (digit) => 'abcdefghij'[digit]);

/** `count` words nobody else says, as one sentence. The fake voice reads the marker and speaks `seconds`. */
const spoken = (key, count, seconds, end = '') => {
  const tail = end ? end.split(' ') : [];
  const filler = Array.from({ length: count - 1 - tail.length }, (_, index) => `${lettered(key)}từ${lettered(index + 1)}`);
  return [`[SEC=${lettered(seconds.toFixed(3))}]`, ...filler, ...tail].join(' ') + (end ? '' : '.');
};

/** Scene word counts: 12 for the conclusion, 18 or more for a body scene, the rest spread over all scenes. */
function spread(words, scenes) {
  const counts = Array.from({ length: scenes }, (_, index) => (index === 0 ? 8 : index === scenes - 1 ? 12 : 18));
  for (let index = 0, left = words - counts.reduce((sum, count) => sum + count, 0); left > 0; left--, index++) counts[index % scenes]++;
  return counts;
}

/** The voice step adds half a second at both ends and 0.2 seconds between scenes. */
const padding = (scenes) => 1 + 0.2 * (scenes - 1);

/** The shared description of one plan: `words` in all, `seconds` of measured narration in all. */
function outline({ points, words, seconds = 1, scenes = points + 2, tag = 'a', evidence = facts, topic = false }) {
  const counts = spread(words, scenes);
  return {
    contentPoints: Array.from({ length: points }, (_, index) => ({
      id: `p${index + 1}`, claim: `Ý số ${index + 1} của bản ${tag}`, ...(!topic && { evidence: evidence[index] }),
    })),
    scenes: counts.map((count, index) => ({
      role: index === 0 ? 'hook' : index === scenes - 1 ? 'takeaway' : 'mechanism',
      ...(index > 0 && index < scenes - 1 && { pointIds: [`p${((index - 1) % points) + 1}`] }),
      count, seconds: Math.max(0.1, (seconds - padding(scenes)) / scenes), key: `${tag}${index}`,
    })),
  };
}

export function slideAnswer(options) {
  const { contentPoints, scenes } = outline(options);
  return JSON.stringify({
    lang: 'vi', title: 'Bản mẫu', tiktokMetadata: { title: 'Bản mẫu', hashtags: ['kit'], description: 'Mô tả.' }, contentPoints,
    slides: scenes.map(({ role, pointIds, count, seconds, key }, index) => ({
      id: `s${index + 1}`, type: index % 2 ? 'bullets' : 'title', role, motion: 'standard', pointIds,
      narration: spoken(key, count, seconds),
      data: index % 2 ? { heading: `Ý ${index}`, items: [{ text: 'Một ý' }] } : { heading: 'Tiêu đề ngắn', subheading: 'Phụ đề' },
    })),
  });
}

export function tourPage(tiles, label = 'Trang') {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>${label}</title></head><body><main id="all-scenes">${
    Array.from({ length: tiles }, (_, index) => `<section id="tile-${index + 1}" class="aspect-[9/16] w-[1080px] rounded-none flex flex-col justify-center px-16 pt-16 pb-96 gap-6">`
      + `<h2 id="t${index + 1}-h" class="ds-title text-7xl">${label} ${index + 1}</h2><p class="text-5xl">Nội dung ${index + 1}.</p></section>`).join('')
  }</main></body></html>`;
}

export function cameraAnswer(options) {
  const { contentPoints, scenes } = outline(options);
  return JSON.stringify({
    title: 'Bản mẫu', tiktokTitle: 'Bản mẫu', tiktokHashtags: ['kit'], tiktokDescription: 'Mô tả.', contentPoints,
    segments: scenes.map(({ role, pointIds, count, seconds, key }, index) => ({
      id: `g${index + 1}`, anchorTag: `s${Math.min(index + 1, options.tiles ?? scenes.length)}`, role, pointIds, narration: spoken(key, count, seconds),
    })),
  });
}

export function framePlanAnswer(options) {
  const { contentPoints, scenes } = outline(options);
  return JSON.stringify({
    title: 'Bản mẫu', musicMood: 'news', hookVariants: [{ id: 'a', text: 'Tiêu đề mở đầu ngắn' }], selectedHook: 'a',
    sourceCoverage: [], contentPoints,
    frames: scenes.map(({ role, pointIds, count, seconds, key }, index) => ({
      id: `f${index + 1}`, role, pointIds, layout: 'hero', motion: 'rise', transition: 'cut', brief: `Khung ${index + 1}`,
      narration: spoken(key, count, seconds, index < scenes.length - 1 ? `cầu nối ${lettered(key)}.` : `kết thúc ${lettered(key)}.`),
      ...(index < scenes.length - 1 && { boundaryAfter: { kind: 'flow', bridge: `cầu nối ${lettered(key)}.` } }),
    })),
    tiktokMetadata: { title: 'Bản mẫu', hashtags: ['kit'], description: 'Mô tả.' },
  });
}

/** Story review that keeps a plan, or replaces every narration with the one of `plan` (a framePlanAnswer). */
export const storyAnswer = (plan) => JSON.stringify(plan ? {
  status: 'fixed', fixes: JSON.parse(plan).frames.map(({ id, narration, boundaryAfter }) => ({ id, narration, ...(boundaryAfter && { boundaryAfter }) })),
} : { status: 'pass', fixes: [], summary: 'ok' });

export const frameHtml = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;position:relative;width:1080px;height:1920px;overflow:hidden;background:#111;color:#fff;font-family:sans-serif}.title{position:absolute;left:120px;top:300px;width:840px;font-size:48px}</style></head><body><div class="title">Khung hình</div></body></html>`;

/** A slide-plan/v1 answer for schema-based templates. `layouts` replaces the layout of the scene at each index. */
export function schemaAnswer({ layouts = [], ...options }) {
  const { contentPoints, scenes } = outline(options);
  return JSON.stringify({
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
    metadata: { title: 'Bản mẫu', description: 'Mô tả.', hashtags: ['#kit'] }, contentPoints,
    scenes: scenes.map(({ role, pointIds, count, seconds, key }, index) => ({
      id: `s${index + 1}`, role, pointIds, narration: spoken(key, count, seconds),
      layout: layouts[index] ?? { kind: 'bullets', heading: `Ý ${index}`, items: ['Một ý'] },
    })),
  });
}
