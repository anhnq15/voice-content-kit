const essentials = ['title', 'bullets', 'image', 'workflow', 'code'];
const visual = ['comparison', 'quiz', 'stat', 'timeline', 'chart', 'logos', 'terminal', 'kinetic', 'sketch'];

export const slideLayouts = {
  standard: [...essentials, ...visual],
  'mixed-a': [...essentials, ...visual, 'stickman'],
  algorithm: [...essentials, 'comparison', 'quiz', 'terminal', 'sketch', 'stickman'],
};
