export const ideaTitle = '功能建议：';
export const ideaTemplate = `### 你想做什么，现在哪里不方便？


### 希望 Vibench 怎么做？


### 现在用什么办法代替？（没有可不写）

`;

// Constants only. No version, account or anything the user wrote goes into the address.
export const ideaUrl = `https://github.com/reorx/vibench/issues/new?title=${encodeURIComponent(ideaTitle)}&body=${encodeURIComponent(ideaTemplate)}`;
