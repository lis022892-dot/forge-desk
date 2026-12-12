import AdmZip from 'adm-zip';
import path from 'node:path';
import type { SkillBundleInfo } from './types';

interface BundleManifest {
  bundle?: string;
  version?: number;
  skills?: { name: string; description?: string }[];
  files?: unknown[];
}

export function parseSkillBundle(zipPath: string): SkillBundleInfo {
  const zip = new AdmZip(zipPath);
  const entry = zip.getEntry('manifest.json');
  if (!entry) throw new Error('技能包缺少 manifest.json');
  const manifest = JSON.parse(entry.getData().toString('utf-8')) as BundleManifest;
  if (manifest.bundle !== 'muse-skill-bundle') throw new Error('不是 muse-skill-bundle 技能包');
  const skills = (manifest.skills ?? []).map((s) => ({ name: s.name, description: s.description ?? '' }));
  const bundleName = path.basename(zipPath);
  const skillList = skills.map((s, i) => `${i + 1}. ${s.name}${s.description ? ` — ${s.description}` : ''}`).join('\n');
  const prompt = `请帮我把一个技能包迁移到这个账号。技能包文件是 ${bundleName}，里面有 manifest.json（清单）和 custom-skills/ 下的技能目录。

技能清单（共 ${skills.length} 个）：
${skillList}

请按顺序做：
1. 解压技能包，读 manifest.json，把 skills 清单逐项列给我确认（名称+一句话用途）。
2. 我确认后，把每个技能目录复制到 ~/workspace/custom-skills/ 下（同名先备份再覆盖），逐个读 SKILL.md 验证能被识别。
3. custom-connectors/ 里的连接器文档同样复制到 ~/workspace/custom-connectors/；注意：连接器需要我本人在新账号重新授权登录，你不要尝试填任何凭证。
4. standing/AGENTS.md 是我的工作规矩，请合并进你的 AGENTS.md（冲突处以新文件为准并向我汇报差异）。
5. 全部完成后汇报：装了几个技能、几个连接器文档、哪些需要我手动授权。`;
  return { bundleName, skills, fileCount: manifest.files?.length ?? 0, prompt };
}
