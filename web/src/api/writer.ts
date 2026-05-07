import { apiClient } from './client';
import type {
  WriterAgent,
  WriterSkill,
} from '@/types/api';

function normalizeWriterSkill(skill: Partial<WriterSkill> & Pick<WriterSkill, 'id' | 'name'>): WriterSkill {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description ?? '',
    triggers: skill.triggers ?? [],
    mode: skill.mode ?? '',
    platform: skill.platform ?? '',
    scenario: skill.scenario ?? 'general',
    tone: skill.tone ?? '',
    structure: skill.structure ?? '',
    evidence_policy: skill.evidence_policy ?? '',
    title_strategy: skill.title_strategy ?? '',
    cta_style: skill.cta_style ?? '',
    anti_patterns: skill.anti_patterns ?? [],
  };
}

function normalizeWriterAgent(agent: Partial<WriterAgent> & Pick<WriterAgent, 'id' | 'label'>): WriterAgent {
  return {
    id: agent.id,
    type: agent.type ?? 'cli',
    label: agent.label,
    description: agent.description ?? '',
    provider: agent.provider ?? '',
    model: agent.model ?? '',
    available: agent.available ?? true,
    version: agent.version ?? null,
    model_options: Array.isArray(agent.model_options) ? agent.model_options : [],
    reasoning_options: Array.isArray(agent.reasoning_options) ? agent.reasoning_options : [],
  };
}

export async function listWriterAgents(): Promise<WriterAgent[]> {
  const res = await apiClient.get<WriterAgent[]>('/writer/agents');
  return res.data.map((agent) => normalizeWriterAgent(agent));
}

export async function rescanWriterAgents(): Promise<WriterAgent[]> {
  const res = await apiClient.post<WriterAgent[]>('/writer/agents/rescan', {});
  return res.data.map((agent) => normalizeWriterAgent(agent));
}

export async function listWriterSkills(): Promise<WriterSkill[]> {
  const res = await apiClient.get<WriterSkill[]>('/writer/skills');
  return res.data.map((skill) => normalizeWriterSkill(skill));
}
