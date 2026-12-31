import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../engine/core/errors.js';
import { atomicWriteJson } from '../engine/core/fs-utils.js';

export const CURRENT_SCHEMA_VERSIONS = Object.freeze({
  project: 1,
  script: 1,
  storyboard: 1,
  visual_bible: 1,
  scene: 1,
  shot: 1,
  asset_record: 1,
  asset_manifest: 1,
  edl: 1,
  character_pack: 1,
  character_rig_2d: 1,
  facial_rig_2d: 1,
  viseme_track: 1
});

/**
 * Normalize legacy documents cleanly to current schemaVersion without mutating caller input.
 */
export function migrateDocument(schemaName, doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new ValidationError(`migrateDocument("${schemaName}") requires an object`);
  }
  const targetVer = CURRENT_SCHEMA_VERSIONS[schemaName] ?? 1;
  const copy = structuredClone(doc);
  if (copy.schemaVersion === undefined) {
    copy.schemaVersion = targetVer;
  }
  return copy;
}

/**
 * Strict JSON Schema definitions & validator for AnimeCinematicStudio.
 */
export const SCHEMAS = {
  project: {
    $id: 'project.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'title', 'width', 'height', 'fps', 'aspectRatio', 'codec', 'colorSpace', 'activeSceneOrder'],
    properties: {
      schemaVersion: { type: 'integer', minimum: 1 },
      projectId: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,64}$' },
      title: { type: 'string', minLength: 1 },
      width: { type: 'integer', minimum: 320, maximum: 7680 },
      height: { type: 'integer', minimum: 180, maximum: 4320 },
      fps: { type: 'integer', enum: [24, 30, 60] },
      aspectRatio: { type: 'string', enum: ['16:9', '21:9', '2.39:1'] },
      codec: { type: 'string', enum: ['h264', 'h265'] },
      colorSpace: { type: 'string', enum: ['bt709', 'bt2020'] },
      activeSceneOrder: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: '^SC[0-9]{3,}$' } },
      edl: { type: 'object' },
      vaultRoot: { type: ['string', 'null'] },
      createdAt: { type: 'string', minLength: 10 },
      updatedAt: { type: 'string', minLength: 10 }
    }
  },

  script: {
    $id: 'script.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'title', 'logline', 'characters', 'environments', 'beats'],
    properties: {
      projectId: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,64}$' },
      title: { type: 'string', minLength: 1 },
      logline: { type: 'string', minLength: 1 },
      acts: { type: 'array', items: { type: 'object' } },
      characters: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['character_id', 'name', 'role'],
          properties: {
            character_id: { type: 'string', pattern: '^CHAR_[A-Z0-9_]+$' },
            name: { type: 'string', minLength: 1 },
            role: { type: 'string', enum: ['protagonist', 'antagonist', 'supporting', 'background'] },
            description: { type: 'string' }
          }
        }
      },
      environments: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['environment_id', 'name', 'time_of_day', 'weather'],
          properties: {
            environment_id: { type: 'string', pattern: '^ENV_[A-Z0-9_]+$' },
            name: { type: 'string', minLength: 1 },
            time_of_day: { type: 'string', minLength: 1 },
            weather: { type: 'string', minLength: 1 },
            notes: { type: 'string' }
          }
        }
      },
      important_objects: { type: 'array', items: { type: 'object' } },
      beats: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['beat_id', 'scene_id', 'summary', 'emotional_state'],
          properties: {
            beat_id: { type: 'string', pattern: '^[A-Za-z0-9_-]{2,32}$' },
            scene_id: { type: 'string', pattern: '^SC[0-9]{3,}$' },
            summary: { type: 'string', minLength: 1 },
            emotional_state: { type: 'string', minLength: 1 }
          }
        }
      }
    }
  },

  storyboard: {
    $id: 'storyboard.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'scenes'],
    properties: {
      projectId: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,64}$' },
      scenes: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['scene_id', 'title', 'shots'],
          properties: {
            scene_id: { type: 'string', pattern: '^SC[0-9]{3,}$' },
            title: { type: 'string', minLength: 1 },
            narrative_purpose: { type: 'string' },
            emotional_arc: { type: 'string' },
            shots: {
              type: 'array',
              items: {
                type: 'object',
                required: ['shot_id'],
                properties: {
                  shot_id: { type: 'string', pattern: '^SH[0-9]{3,}$' },
                  shot_type: { type: 'string' },
                  duration_sec: { type: 'number', exclusiveMinimum: 0 },
                  summary: { type: 'string' }
                }
              }
            }
          }
        }
      }
    }
  },

  visual_bible: {
    $id: 'visual_bible.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'art_direction', 'characters', 'environments'],
    properties: {
      projectId: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,64}$' },
      art_direction: {
        type: 'object',
        additionalProperties: false,
        required: ['visual_identity', 'line_art', 'shading_approach', 'palette', 'lighting_language'],
        properties: {
          visual_identity: { type: 'string', minLength: 1 },
          line_art: { type: 'string', minLength: 1 },
          shading_approach: { type: 'string', minLength: 1 },
          palette: { type: 'array', minItems: 1, items: { type: 'string', pattern: '^#[0-9a-fA-F]{6,8}$' } },
          lighting_language: { type: 'string', minLength: 1 },
          texture: { type: 'string' },
          detail_level: { type: 'string' }
        }
      },
      characters: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['character_id', 'name', 'face_proportions', 'hair', 'eyes', 'clothing', 'colors', 'expressions'],
          properties: {
            character_id: { type: 'string', pattern: '^CHAR_[A-Z0-9_]+$' },
            name: { type: 'string', minLength: 1 },
            face_proportions: { type: 'string', minLength: 1 },
            hair: { type: 'string', minLength: 1 },
            eyes: { type: 'string', minLength: 1 },
            clothing: { type: 'string', minLength: 1 },
            accessories: { type: 'array', items: { type: 'string' } },
            body_proportions: { type: 'string' },
            colors: { type: 'object' },
            expressions: { type: 'array', minItems: 1, items: { type: 'string' } },
            approved_poses: { type: 'array', items: { type: 'string' } }
          }
        }
      },
      environments: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['environment_id', 'name', 'architecture', 'time_of_day', 'weather', 'lighting'],
          properties: {
            environment_id: { type: 'string', pattern: '^ENV_[A-Z0-9_]+$' },
            name: { type: 'string', minLength: 1 },
            architecture: { type: 'string', minLength: 1 },
            geography: { type: 'string' },
            time_of_day: { type: 'string', minLength: 1 },
            weather: { type: 'string', minLength: 1 },
            lighting: { type: 'string', minLength: 1 },
            color_continuity: { type: 'string' }
          }
        }
      }
    }
  },

  shot: {
    $id: 'shot.schema.json',
    type: 'object',
    additionalProperties: false,
    required: [
      'shot_id', 'scene_id', 'start_sec', 'duration_sec', 'shot_type',
      'camera_angle', 'camera_movement', 'composition', 'lighting',
      'atmosphere', 'animation', 'transition', 'audio', 'emotional_purpose'
    ],
    properties: {
      shot_id: { type: 'string', pattern: '^SH[0-9]{3,}$' },
      scene_id: { type: 'string', pattern: '^SC[0-9]{3,}$' },
      start_sec: { type: 'number', minimum: 0 },
      duration_sec: { type: 'number', exclusiveMinimum: 0, maximum: 300 },
      shot_type: {
        type: 'string',
        enum: ['extreme_wide', 'wide', 'medium', 'close_up', 'extreme_close_up', 'over_the_shoulder', 'insert', 'establishing']
      },
      camera_angle: {
        type: 'string',
        enum: ['eye_level', 'low_angle', 'high_angle', 'birds_eye', 'dutch', 'worms_eye']
      },
      camera_movement: {
        type: 'string',
        enum: ['static', 'slow_zoom_in', 'slow_zoom_out', 'dolly_in', 'dolly_out', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down', 'tracking', 'crane', 'handheld']
      },
      composition: { type: 'object' },
      camera: { type: 'object' },
      layers: { type: 'array', items: { type: 'object' } },
      character_positioning: { type: 'array', items: { type: 'object' } },
      background_requirements: { type: 'array', items: { type: 'string' } },
      foreground_requirements: { type: 'array', items: { type: 'string' } },
      lighting: { type: 'object' },
      atmosphere: { type: 'object' },
      animation: { type: 'object' },
      transition: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'duration_sec'],
        properties: {
          type: {
            type: 'string',
            enum: [
              'hard_cut', 'cross_dissolve', 'fade_black', 'fade_to_black', 'fade_from_black',
              'fade_white', 'fade_through_color', 'match_cut', 'impact_flash',
              'wipe_svg', 'wipe', 'directional_wipe', 'mask', 'depth_aware'
            ]
          },
          duration_sec: { type: 'number', minimum: 0, maximum: 10 }
        }
      },
      audio: { type: 'object' },
      emotional_purpose: { type: 'string', minLength: 1 },
      xsheet: { type: ['object', 'null'] },
      visemeTrack: { type: ['object', 'null'] },
      asset_refs: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: '^AST_[A-Z0-9_]{3,64}$' } },
      approval_status: { type: 'string', enum: ['draft', 'pending_review', 'approved', 'rejected'] }
    }
  },

  scene: {
    $id: 'scene.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['scene_id', 'title', 'duration_sec', 'fps', 'width', 'height', 'shots', 'layers', 'camera', 'lighting', 'effects', 'audio'],
    properties: {
      schemaVersion: { type: 'integer', minimum: 1 },
      scene_id: { type: 'string', pattern: '^SC[0-9]{3,}$' },
      title: { type: 'string', minLength: 1 },
      duration_sec: { type: 'number', exclusiveMinimum: 0, maximum: 1800 },
      fps: { type: 'integer', enum: [24, 30, 60] },
      width: { type: 'integer', minimum: 320, maximum: 7680 },
      height: { type: 'integer', minimum: 180, maximum: 4320 },
      shots: { type: 'array', minItems: 1 },
      layers: { type: 'array', items: { type: 'object' } },
      camera: { type: 'object' },
      lighting: { type: 'object' },
      effects: { type: 'object' },
      audio: { type: 'object' },
      xsheet: { type: ['object', 'null'] },
      transition_in: { type: 'object' },
      transition_out: { type: 'object' },
      isolated: { type: 'boolean' },
      notes: { type: 'string' }
    }
  },

  asset_record: {
    $id: 'asset_record.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['asset_id', 'asset_name', 'category', 'file_path', 'sha256', 'byte_size', 'source', 'resolution', 'format', 'transparency', 'approval_status'],
    properties: {
      asset_id: { type: 'string', pattern: '^AST_[A-Z0-9_]{3,64}$' },
      asset_name: { type: 'string', minLength: 1 },
      category: { type: 'string', enum: ['characters', 'environments', 'foregrounds', 'props', 'effects', 'textures', 'audio'] },
      file_path: { type: 'string', minLength: 1 },
      sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      byte_size: { type: 'integer', minimum: 1 },
      source: { type: 'string', minLength: 1 },
      resolution: {
        type: 'object',
        additionalProperties: false,
        required: ['width', 'height'],
        properties: {
          width: { type: 'integer', minimum: 0 },
          height: { type: 'integer', minimum: 0 }
        }
      },
      // Strictly formats implemented by media-inspector.js (no silent unparsed extensions)
      format: { type: 'string', enum: ['png', 'webp', 'jpg', 'svg', 'wav'] },
      transparency: {
        type: 'object',
        additionalProperties: false,
        required: ['hasAlpha', 'mode'],
        properties: {
          hasAlpha: { type: 'boolean' },
          mode: { type: 'string', enum: ['rgba', 'palette_trns', 'grayscale_alpha', 'vector_alpha', 'opaque', 'audio_none'] },
          inspected: { type: 'boolean' },
          variableAlphaDetected: { type: ['boolean', 'null'] }
        }
      },
      audio: {
        type: ['object', 'null'],
        additionalProperties: false,
        required: ['sampleRate', 'channels', 'bitsPerSample', 'durationSec'],
        properties: {
          sampleRate: { type: 'integer', minimum: 1 },
          channels: { type: 'integer', minimum: 1 },
          bitsPerSample: { type: 'integer', minimum: 1 },
          durationSec: { type: 'number', exclusiveMinimum: 0 }
        }
      },
      scene_references: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: '^SC[0-9]{3,}$' } },
      shot_references: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: '^SC[0-9]{3,}:SH[0-9]{3,}$' } },
      character_reference: { type: ['string', 'null'], pattern: '^CHAR_[A-Z0-9_]+$' },
      environment_reference: { type: ['string', 'null'], pattern: '^ENV_[A-Z0-9_]+$' },
      atlas: { type: ['object', 'null'] },
      approval_status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'needs_upscale'] },
      production_notes: { type: 'string' }
    }
  },

  asset_manifest: {
    $id: 'asset_manifest.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'version', 'assets'],
    properties: {
      schemaVersion: { type: 'integer', minimum: 1 },
      projectId: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,64}$' },
      version: { type: 'string', minLength: 1 },
      updatedAt: { type: 'string' },
      assets: { type: 'array', items: { type: 'object' } }
    }
  },

  edl: {
    $id: 'edl.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['edlId', 'projectId', 'fps', 'clips'],
    properties: {
      schema: { type: 'string' },
      schemaVersion: { type: 'integer', minimum: 1 },
      edlId: { type: 'string', pattern: '^[A-Za-z0-9_-]{2,64}$' },
      projectId: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,64}$' },
      fps: { type: 'integer', enum: [24, 30, 60] },
      totalFrames: { type: 'integer', minimum: 0 },
      totalDurationSec: { type: 'number', minimum: 0 },
      sceneOrder: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: '^SC[0-9]{3,}$' } },
      clips: { type: 'array', minItems: 1, items: { type: 'object' } },
      transitions: { type: 'array', items: { type: 'object' } },
      audio: { type: 'object' }
    }
  },

  atlas_rect: {
    $id: 'atlas_rect.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['x', 'y', 'width', 'height'],
    properties: {
      x: { type: 'integer', minimum: 0 },
      y: { type: 'integer', minimum: 0 },
      width: { type: 'integer', minimum: 1 },
      height: { type: 'integer', minimum: 1 },
      pivotX: { type: ['number', 'null'], minimum: 0, maximum: 1 },
      pivotY: { type: ['number', 'null'], minimum: 0, maximum: 1 },
      expression: { type: ['string', 'null'], minLength: 1 },
      pose: { type: ['string', 'null'], minLength: 1 }
    }
  },

  sprite_atlas: {
    $id: 'sprite_atlas.schema.json',
    type: 'object',
    additionalProperties: false,
    properties: {
      atlasAssetId: { type: ['string', 'null'], pattern: '^AST_[A-Z0-9_]{3,64}$' },
      assetId: { type: ['string', 'null'], minLength: 1 },
      filePath: { type: ['string', 'null'], minLength: 1 },
      src: { type: ['string', 'null'], minLength: 1 },
      frameWidth: { type: 'integer', minimum: 1 },
      frameHeight: { type: 'integer', minimum: 1 },
      cols: { type: 'integer', minimum: 1 },
      rows: { type: 'integer', minimum: 1 },
      count: { type: 'integer', minimum: 1 },
      margin: { type: 'integer', minimum: 0 },
      spacing: { type: 'integer', minimum: 0 },
      imageWidth: { type: 'integer', minimum: 1 },
      imageHeight: { type: 'integer', minimum: 1 },
      pivot: {
        type: 'object',
        additionalProperties: false,
        properties: {
          x: { type: 'number', minimum: 0, maximum: 1 },
          y: { type: 'number', minimum: 0, maximum: 1 }
        }
      },
      frames: { type: ['array', 'object'] }
    }
  },

  animation_eval: {
    $id: 'animation_eval.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['frameIndex', 'frameRate', 'interpolation'],
    properties: {
      frameIndex: { type: 'integer', minimum: 0 },
      frameRate: { type: 'integer', enum: [24, 30, 60] },
      interpolation: {
        type: 'string',
        enum: ['linear', 'ease_in_out', 'ease_in', 'ease_out', 'snap', 'stepped', 'hold', 'cubic_bezier']
      },
      exposureCadence: { type: 'integer', enum: [1, 2, 3] },
      cubicBezier: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' } },
      deterministicTimeSec: { type: 'number', minimum: 0 }
    }
  },

  character_animation: {
    $id: 'character_animation.schema.json',
    type: 'object',
    additionalProperties: false,
    properties: {
      expression: { type: 'string', minLength: 1 },
      pose: { type: 'string', minLength: 1 },
      spriteFrame: { type: ['integer', 'string'] },
      exposureCadence: { type: 'integer', enum: [1, 2, 3] },
      atlasRect: { type: 'object' },
      spriteAtlas: { type: 'object' }
    }
  },

  cel_frame: {
    $id: 'cel_frame.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['drawingId'],
    properties: {
      celId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      drawingId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      exposureFrames: { type: 'integer', minimum: 1, maximum: 7200 },
      durationFrames: { type: 'integer', minimum: 1, maximum: 7200 },
      hold: { type: 'boolean' },
      assetId: { type: 'string', pattern: '^AST_[A-Z0-9_]{3,64}$' },
      src: { type: 'string', minLength: 1 },
      filePath: { type: 'string', minLength: 1 },
      file_path: { type: 'string', minLength: 1 },
      atlasRect: { type: 'object' },
      spriteFrame: { type: ['integer', 'string'] },
      svgGroupId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      zIndex: { type: 'number' },
      opacity: { type: 'number', minimum: 0, maximum: 1 },
      offsetX: { type: 'number' },
      offsetY: { type: 'number' },
      scaleX: { type: 'number' },
      scaleY: { type: 'number' },
      rotationDeg: { type: 'number' },
      notes: { type: 'string' }
    }
  },

  cel_clip: {
    $id: 'cel_clip.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['clipId'],
    properties: {
      clipId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      name: { type: 'string', minLength: 1 },
      layerId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      layerOrder: { type: 'number' },
      zIndex: { type: 'number' },
      fps: { type: 'integer', enum: [24, 30, 60] },
      startFrame: { type: 'integer', minimum: 0 },
      durationFrames: { type: 'integer', minimum: 1, maximum: 432000 },
      cadence: { type: 'integer', enum: [1, 2, 3] },
      exposureCadence: { type: 'integer', enum: [1, 2, 3] },
      loop: { type: 'boolean' },
      playbackMode: { type: 'string', enum: ['once', 'clamp', 'loop', 'ping_pong'] },
      loopMode: { type: 'string', enum: ['once', 'clamp', 'loop', 'ping_pong'] },
      celType: { type: 'string', enum: ['png_sequence', 'svg_groups', 'atlas', 'hybrid'] },
      svgSrc: { type: 'string', minLength: 1 },
      svgContent: { type: 'string', minLength: 1 },
      pinned: { type: 'boolean' },
      characterId: { type: 'string', pattern: '^CHAR_[A-Z0-9_]+$' },
      visible: { type: 'boolean' },
      exposures: { type: 'array', minItems: 1, items: { type: 'object' } },
      cels: { type: 'array', minItems: 1, items: { type: 'object' } },
      tags: { type: 'array', items: { type: 'string' } },
      notes: { type: 'string' }
    }
  },

  cel_xsheet: {
    $id: 'cel_xsheet.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['xsheetId'],
    properties: {
      xsheetId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      title: { type: 'string', minLength: 1 },
      fps: { type: 'integer', enum: [24, 30, 60] },
      totalFrames: { type: 'integer', minimum: 1, maximum: 432000 },
      tracks: { type: 'array', items: { type: 'object' } },
      clips: { type: 'array', items: { type: 'object' } },
      notes: { type: 'string' }
    }
  },

  bone_def: {
    $id: 'bone_def.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: {
      id: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      parent: { type: ['string', 'null'], pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      x: { type: 'number' },
      y: { type: 'number' },
      rotationDeg: { type: 'number' },
      scaleX: { type: 'number' },
      scaleY: { type: 'number' },
      length: { type: 'number', minimum: 0 },
      inheritRotation: { type: 'boolean' },
      inheritScale: { type: 'boolean' },
      limits: {
        type: ['object', 'null'],
        properties: {
          minDeg: { type: 'number' },
          maxDeg: { type: 'number' },
          minScaleX: { type: 'number' },
          maxScaleX: { type: 'number' },
          minScaleY: { type: 'number' },
          maxScaleY: { type: 'number' },
          minX: { type: 'number' },
          maxX: { type: 'number' },
          minY: { type: 'number' },
          maxY: { type: 'number' }
        }
      }
    }
  },

  ik_chain_def: {
    $id: 'ik_chain_def.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['id', 'upperBone', 'lowerBone'],
    properties: {
      id: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      type: { type: 'string', enum: ['two_bone'] },
      upperBone: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      lowerBone: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      effectorBone: { type: ['string', 'null'], pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      upperLength: { type: 'number', exclusiveMinimum: 0 },
      lowerLength: { type: 'number', exclusiveMinimum: 0 },
      bendDirection: { type: 'integer', enum: [-1, 1] },
      lockEffectorRotation: { type: 'boolean' },
      targetBone: { type: ['string', 'null'] }
    }
  },

  skeleton_def: {
    $id: 'skeleton_def.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['bones'],
    properties: {
      skeletonId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      coordinateSpace: { type: 'string', enum: ['y_down', 'y_up'] },
      bones: { type: 'array', minItems: 1, items: { type: 'object' } },
      sockets: { type: ['object', 'array'] },
      ikChains: { type: 'array', items: { type: 'object' } }
    }
  },

  mesh_2d: {
    $id: 'mesh_2d.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['meshId', 'vertices', 'uvs', 'triangles', 'weights'],
    properties: {
      meshId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      slotId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      assetId: { type: ['string', 'null'] },
      src: { type: ['string', 'null'] },
      filePath: { type: ['string', 'null'] },
      zIndex: { type: 'number' },
      deformMode: { type: 'string', enum: ['lbs', 'dqs', 'rigid'] },
      uvScaleX: { type: 'number', exclusiveMinimum: 0 },
      uvScaleY: { type: 'number', exclusiveMinimum: 0 },
      vertices: { type: 'array', minItems: 3 },
      uvs: { type: 'array', minItems: 3 },
      triangles: { type: 'array', minItems: 1 },
      weights: { type: 'array', minItems: 3 },
      correctives: { type: 'array', items: { type: 'object' } }
    }
  },

  rig_slot_def: {
    $id: 'rig_slot_def.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['slotId'],
    properties: {
      slotId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      boneId: { type: ['string', 'null'] },
      socketId: { type: ['string', 'null'] },
      meshId: { type: ['string', 'null'] },
      assetId: { type: ['string', 'null'] },
      src: { type: ['string', 'null'] },
      filePath: { type: ['string', 'null'] },
      width: { type: ['number', 'null'], exclusiveMinimum: 0 },
      height: { type: ['number', 'null'], exclusiveMinimum: 0 },
      pivotX: { type: 'number', minimum: 0, maximum: 1 },
      pivotY: { type: 'number', minimum: 0, maximum: 1 },
      offsetX: { type: 'number' },
      offsetY: { type: 'number' },
      rotationDeg: { type: 'number' },
      scaleX: { type: 'number' },
      scaleY: { type: 'number' },
      opacity: { type: 'number', minimum: 0, maximum: 1 },
      zIndex: { type: 'number' },
      visible: { type: 'boolean' },
      defaultVariant: { type: ['string', 'null'] },
      variants: { type: 'object' },
      celClip: { type: ['object', 'null'] }
    }
  },

  character_rig_2d: {
    $id: 'character_rig_2d.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['rigId', 'skeleton'],
    properties: {
      schema: { type: 'string' },
      schemaVersion: { type: 'integer', minimum: 1 },
      rigId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      characterId: { type: ['string', 'null'], pattern: '^CHAR_[A-Z0-9_]+$' },
      baseHeightCm: { type: ['number', 'null'], exclusiveMinimum: 0 },
      width: { type: 'integer', minimum: 32 },
      height: { type: 'integer', minimum: 32 },
      skeleton: { type: 'object' },
      meshes: { type: 'array', items: { type: 'object' } },
      slots: { type: 'array', items: { type: 'object' } },
      posePresets: { type: 'object' },
      hybridCelClip: { type: ['object', 'null'] },
      facialRig: { type: ['object', 'null'] },
      visemeTrack: { type: ['object', 'null'] },
      notes: { type: 'string' }
    }
  },

  viseme_track: {
    $id: 'viseme_track.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['trackId', 'events'],
    properties: {
      schema: { type: 'string' },
      schemaVersion: { type: 'integer', minimum: 1 },
      trackId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      characterId: { type: ['string', 'null'], pattern: '^CHAR_[A-Z0-9_]+$' },
      language: { type: 'string', enum: ['ar', 'en', 'ja', 'auto'] },
      sourceType: { type: 'string', enum: ['forced_aligner', 'text_rule', 'manual', 'coarse_amplitude_draft'] },
      draftWarning: { type: 'string' },
      fps: { type: 'integer', enum: [24, 30, 60] },
      minHoldFrames: { type: 'integer', minimum: 1, maximum: 24 },
      startFrame: { type: 'integer', minimum: 0 },
      endFrame: { type: 'integer', minimum: 0 },
      events: {
        type: 'array',
        items: {
          type: 'object',
          required: ['startFrame', 'endFrame', 'viseme'],
          properties: {
            startFrame: { type: 'integer', minimum: 0 },
            endFrame: { type: 'integer', minimum: 1 },
            viseme: { type: 'string', enum: ['X', 'M', 'A', 'I', 'U', 'E', 'O', 'FV', 'TH_L'] },
            phoneme: { type: ['string', 'null'] },
            word: { type: ['string', 'null'] },
            locked: { type: 'boolean' }
          }
        }
      }
    }
  },

  facial_rig_2d: {
    $id: 'facial_rig_2d.schema.json',
    type: 'object',
    additionalProperties: false,
    required: ['facialRigId'],
    properties: {
      schema: { type: 'string' },
      schemaVersion: { type: 'integer', minimum: 1 },
      facialRigId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,128}$' },
      characterId: { type: ['string', 'null'], pattern: '^CHAR_[A-Z0-9_]+$' },
      headBoneId: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      headSocketId: { type: ['string', 'null'], pattern: '^[a-zA-Z0-9_.:-]{1,64}$' },
      zIndexBase: { type: 'number' },
      fps: { type: 'integer', enum: [24, 30, 60] },
      defaultExpression: { type: 'string', minLength: 1 },
      defaultGaze: { type: 'object' },
      eyes: { type: 'object' },
      brows: { type: 'object' },
      mouth: { type: 'object' },
      blink: { type: 'object' },
      blinkOverrides: { type: 'array', items: { type: 'object' } },
      expressions: { type: 'object' },
      expressionTrack: { type: 'array', items: { type: 'object' } },
      gazeTrack: { type: 'array', items: { type: 'object' } },
      overlays: { type: 'object' },
      visemeTrack: { type: ['object', 'null'] },
      notes: { type: 'string' }
    }
  }
};

function checkType(val, spec) {
  const allowed = Array.isArray(spec) ? spec : [spec];
  return allowed.some(t => {
    if (t === 'null') return val === null;
    if (t === 'array') return Array.isArray(val);
    if (t === 'integer') return typeof val === 'number' && Number.isInteger(val);
    if (t === 'number') return typeof val === 'number' && Number.isFinite(val);
    if (t === 'object') return val !== null && typeof val === 'object' && !Array.isArray(val);
    return typeof val === t;
  });
}

function validateUniqueIds(arr, keyName, ptr, issues) {
  if (!Array.isArray(arr)) return;
  const seen = new Set();
  arr.forEach((item, idx) => {
    const id = item?.[keyName];
    if (typeof id === 'string') {
      if (seen.has(id)) {
        issues.push({ path: `${ptr}[${idx}].${keyName}`, code: 'DUPLICATE_ID', message: `Duplicate ${keyName} "${id}"` });
      }
      seen.add(id);
    }
  });
}

function validateNode(value, schema, ptr, issues) {
  if (!schema) return;
  if (schema.type && !checkType(value, schema.type)) {
    issues.push({ path: ptr, code: 'TYPE', message: `Expected ${JSON.stringify(schema.type)}, got ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}` });
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    issues.push({ path: ptr, code: 'ENUM', message: `Value ${JSON.stringify(value)} must be one of [${schema.enum.join(', ')}]` });
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push({ path: ptr, code: 'MIN_LENGTH', message: `String shorter than ${schema.minLength}` });
    }
    if (schema.pattern && !(new RegExp(schema.pattern).test(value))) {
      issues.push({ path: ptr, code: 'PATTERN', message: `Value "${value}" does not match ${schema.pattern}` });
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push({ path: ptr, code: 'MINIMUM', message: `Value ${value} < ${schema.minimum}` });
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      issues.push({ path: ptr, code: 'EXCLUSIVE_MINIMUM', message: `Value ${value} must be > ${schema.exclusiveMinimum}` });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push({ path: ptr, code: 'MAXIMUM', message: `Value ${value} > ${schema.maximum}` });
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push({ path: ptr, code: 'MIN_ITEMS', message: `Expected at least ${schema.minItems} item(s)` });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push({ path: ptr, code: 'MAX_ITEMS', message: `Expected at most ${schema.maxItems} item(s)` });
    }
    if (schema.uniqueItems) {
      const seen = new Set();
      value.forEach((v, i) => {
        const k = typeof v === 'object' ? JSON.stringify(v) : String(v);
        if (seen.has(k)) issues.push({ path: `${ptr}[${i}]`, code: 'UNIQUE_ITEMS', message: `Duplicate array element ${k}` });
        seen.add(k);
      });
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        validateNode(value[i], schema.items, `${ptr}[${i}]`, issues);
      }
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (schema.required) {
      for (const key of schema.required) {
        if (!(key in value) || value[key] === undefined) {
          issues.push({ path: `${ptr}.${key}`, code: 'REQUIRED', message: `Missing required property "${key}"` });
        }
      }
    }
    if (schema.properties) {
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!(key in schema.properties)) {
            issues.push({ path: `${ptr}.${key}`, code: 'ADDITIONAL_PROPERTY', message: `Unexpected property "${key}"` });
          }
        }
      }
      for (const [k, propSchema] of Object.entries(schema.properties)) {
        if (k in value && value[k] !== undefined) {
          validateNode(value[k], propSchema, `${ptr}.${k}`, issues);
        }
      }
    }
  }
}

const VALID_INTERPOLATIONS = new Set(['linear', 'ease_in_out', 'ease_in', 'ease_out', 'snap', 'stepped', 'hold', 'cubic_bezier']);

function validateCubicBezierControls(ctrl, ptr, issues) {
  if (!Array.isArray(ctrl) || ctrl.length !== 4 || !ctrl.every(n => typeof n === 'number' && Number.isFinite(n))) {
    issues.push({ path: ptr, code: 'INVALID_CUBIC_BEZIER', message: 'cubicBezier must be 4 finite numbers [x1, y1, x2, y2]' });
    return;
  }
  if (ctrl[0] < 0 || ctrl[0] > 1 || ctrl[2] < 0 || ctrl[2] > 1) {
    issues.push({ path: ptr, code: 'INVALID_CUBIC_BEZIER', message: 'cubicBezier x1 and x2 must lie in [0, 1]' });
  }
}

function validateSpriteAtlasSemantics(atlas, ptr, issues) {
  validateNode(atlas, SCHEMAS.sprite_atlas, ptr, issues);
  if (!atlas || typeof atlas !== 'object') return;
  const hasGrid = atlas.frameWidth !== undefined || atlas.frameHeight !== undefined || atlas.cols !== undefined;
  if (hasGrid && (!atlas.frameWidth || !atlas.frameHeight || !atlas.cols)) {
    issues.push({ path: ptr, code: 'INVALID_SPRITE_ATLAS', message: 'Grid spriteAtlas requires frameWidth, frameHeight, and cols >= 1' });
  }
  if (!hasGrid && !atlas.frames) {
    issues.push({ path: ptr, code: 'INVALID_SPRITE_ATLAS', message: 'spriteAtlas must define grid dimensions or frames map/array' });
  }
  if (Array.isArray(atlas.frames)) {
    if (atlas.frames.length === 0) {
      issues.push({ path: `${ptr}.frames`, code: 'MIN_ITEMS', message: 'spriteAtlas.frames array cannot be empty' });
    }
    atlas.frames.forEach((f, idx) => validateNode(f, SCHEMAS.atlas_rect, `${ptr}.frames[${idx}]`, issues));
  } else if (atlas.frames && typeof atlas.frames === 'object') {
    const entries = Object.entries(atlas.frames);
    if (entries.length === 0) {
      issues.push({ path: `${ptr}.frames`, code: 'MIN_ITEMS', message: 'spriteAtlas.frames map cannot be empty' });
    }
    for (const [key, rect] of entries) {
      validateNode(rect, SCHEMAS.atlas_rect, `${ptr}.frames.${key}`, issues);
    }
  }
}

function validateSpriteFrameValue(sf, ptr, issues) {
  if (typeof sf === 'number') {
    if (!Number.isInteger(sf) || sf < 0) {
      issues.push({ path: ptr, code: 'INVALID_SPRITE_FRAME', message: `spriteFrame index must be non-negative integer, got ${sf}` });
    }
  } else if (typeof sf === 'string') {
    if (sf.trim().length === 0) {
      issues.push({ path: ptr, code: 'INVALID_SPRITE_FRAME', message: 'spriteFrame string key cannot be empty' });
    }
  } else {
    issues.push({ path: ptr, code: 'INVALID_SPRITE_FRAME', message: `Invalid spriteFrame type ${typeof sf}` });
  }
}

function validateLayerOrCharAnimation(item, ptr, issues) {
  if (!item || typeof item !== 'object') return;
  if (item.exposureCadence !== undefined && ![1, 2, 3].includes(item.exposureCadence)) {
    issues.push({ path: `${ptr}.exposureCadence`, code: 'ENUM', message: `exposureCadence must be 1, 2, or 3, got ${item.exposureCadence}` });
  }
  if (item.expression !== undefined && (typeof item.expression !== 'string' || item.expression.length === 0)) {
    issues.push({ path: `${ptr}.expression`, code: 'TYPE', message: 'expression must be a non-empty string' });
  }
  if (item.pose !== undefined && (typeof item.pose !== 'string' || item.pose.length === 0)) {
    issues.push({ path: `${ptr}.pose`, code: 'TYPE', message: 'pose must be a non-empty string' });
  }
  if (item.spriteFrame !== undefined && item.spriteFrame !== null) {
    validateSpriteFrameValue(item.spriteFrame, `${ptr}.spriteFrame`, issues);
  }
  if (item.atlasRect !== undefined && item.atlasRect !== null) {
    validateNode(item.atlasRect, SCHEMAS.atlas_rect, `${ptr}.atlasRect`, issues);
  }
  if (item.spriteAtlas !== undefined && item.spriteAtlas !== null) {
    validateSpriteAtlasSemantics(item.spriteAtlas, `${ptr}.spriteAtlas`, issues);
  }
  if (item.rigSpec !== undefined && item.rigSpec !== null) {
    validateCharacterRigSemantics(item.rigSpec, `${ptr}.rigSpec`, issues);
  }
  if (item.facialRig !== undefined && item.facialRig !== null) {
    validateNode(item.facialRig, SCHEMAS.facial_rig_2d, `${ptr}.facialRig`, issues);
  }
  if (item.visemeTrack !== undefined && item.visemeTrack !== null) {
    validateNode(item.visemeTrack, SCHEMAS.viseme_track, `${ptr}.visemeTrack`, issues);
  }
  if (Array.isArray(item.keyframes)) {
    item.keyframes.forEach((kf, idx) => {
      const kPtr = `${ptr}.keyframes[${idx}]`;
      const hasT = kf && typeof kf.t === 'number' && Number.isFinite(kf.t) && kf.t >= 0;
      const hasFrame = kf && Number.isInteger(kf.frame) && kf.frame >= 0;
      if (!kf || typeof kf !== 'object' || (!hasT && !hasFrame)) {
        issues.push({ path: `${kPtr}.t`, code: 'INVALID_KEYFRAME_TIME', message: 'Keyframe requires finite t >= 0 or integer frame >= 0' });
      }
      if (kf?.frame !== undefined && (!Number.isInteger(kf.frame) || kf.frame < 0)) {
        issues.push({ path: `${kPtr}.frame`, code: 'INVALID_KEYFRAME_TIME', message: 'Keyframe integer frame must be >= 0' });
      }
      if (kf?.t !== undefined && (typeof kf.t !== 'number' || !Number.isFinite(kf.t) || kf.t < 0)) {
        issues.push({ path: `${kPtr}.t`, code: 'INVALID_KEYFRAME_TIME', message: 'Keyframe time t must be finite number >= 0' });
      }
      if (kf?.easing !== undefined && !VALID_INTERPOLATIONS.has(kf.easing)) {
        issues.push({ path: `${kPtr}.easing`, code: 'ENUM', message: `Unsupported interpolation "${kf.easing}"` });
      }
      if (kf?.easing === 'cubic_bezier') {
        validateCubicBezierControls(kf.cubicBezier, `${kPtr}.cubicBezier`, issues);
      }
      if (kf?.value && typeof kf.value === 'object') {
        if (kf.value.spriteFrame !== undefined && kf.value.spriteFrame !== null) {
          validateSpriteFrameValue(kf.value.spriteFrame, `${kPtr}.value.spriteFrame`, issues);
        }
        if (kf.value.atlasRect !== undefined && kf.value.atlasRect !== null) {
          validateNode(kf.value.atlasRect, SCHEMAS.atlas_rect, `${kPtr}.value.atlasRect`, issues);
        }
      }
    });
  }
}

function validateCelFrameSemantics(frameSpec, ptr, issues) {
  validateNode(frameSpec, SCHEMAS.cel_frame, ptr, issues);
  if (!frameSpec || typeof frameSpec !== 'object') return;
  if (frameSpec.atlasRect !== undefined && frameSpec.atlasRect !== null) {
    validateNode(frameSpec.atlasRect, SCHEMAS.atlas_rect, `${ptr}.atlasRect`, issues);
  }
  if (frameSpec.spriteFrame !== undefined && frameSpec.spriteFrame !== null) {
    validateSpriteFrameValue(frameSpec.spriteFrame, `${ptr}.spriteFrame`, issues);
  }
  if (frameSpec.exposureFrames !== undefined && frameSpec.durationFrames !== undefined && frameSpec.exposureFrames !== frameSpec.durationFrames) {
    issues.push({
      path: `${ptr}.durationFrames`,
      code: 'CONFLICTING_EXPOSURE_DURATION',
      message: 'exposureFrames and durationFrames conflict'
    });
  }
}

function validateCelClipSemantics(clipSpec, ptr, issues) {
  validateNode(clipSpec, SCHEMAS.cel_clip, ptr, issues);
  if (!clipSpec || typeof clipSpec !== 'object') return;
  const exposures = Array.isArray(clipSpec.exposures)
    ? clipSpec.exposures
    : (Array.isArray(clipSpec.cels) ? clipSpec.cels : null);
  if (!exposures || exposures.length === 0) {
    issues.push({
      path: `${ptr}.exposures`,
      code: 'MISSING_EXPOSURES',
      message: 'cel_clip requires a non-empty exposures (or cels) array'
    });
    return;
  }
  exposures.forEach((exp, idx) => {
    const ePtr = `${ptr}.${Array.isArray(clipSpec.exposures) ? 'exposures' : 'cels'}[${idx}]`;
    validateCelFrameSemantics(exp, ePtr, issues);
  });
}

function validateCelXSheetSemantics(xsheetSpec, ptr, issues) {
  validateNode(xsheetSpec, SCHEMAS.cel_xsheet, ptr, issues);
  if (!xsheetSpec || typeof xsheetSpec !== 'object') return;
  const trackList = Array.isArray(xsheetSpec.tracks) ? xsheetSpec.tracks : [];
  const clipList = Array.isArray(xsheetSpec.clips) ? xsheetSpec.clips : [];
  const seenClipIds = new Set();

  clipList.forEach((clip, idx) => {
    const cPtr = `${ptr}.clips[${idx}]`;
    if (clip?.clipId) {
      if (seenClipIds.has(clip.clipId)) {
        issues.push({ path: `${cPtr}.clipId`, code: 'DUPLICATE_ID', message: `Duplicate clipId "${clip.clipId}"` });
      }
      seenClipIds.add(clip.clipId);
    }
    validateCelClipSemantics(clip, cPtr, issues);
  });

  const seenTrackIds = new Set();
  trackList.forEach((tr, ti) => {
    const tPtr = `${ptr}.tracks[${ti}]`;
    if (!tr || typeof tr !== 'object' || typeof tr.trackId !== 'string' || tr.trackId.length === 0) {
      issues.push({ path: `${tPtr}.trackId`, code: 'REQUIRED', message: 'X-sheet track requires trackId' });
      return;
    }
    if (seenTrackIds.has(tr.trackId)) {
      issues.push({ path: `${tPtr}.trackId`, code: 'DUPLICATE_ID', message: `Duplicate trackId "${tr.trackId}"` });
    }
    seenTrackIds.add(tr.trackId);
    if (tr.layerOrder !== undefined && (typeof tr.layerOrder !== 'number' || !Number.isFinite(tr.layerOrder))) {
      issues.push({ path: `${tPtr}.layerOrder`, code: 'TYPE', message: 'track.layerOrder must be a finite number' });
    }
    if (tr.clips !== undefined && !Array.isArray(tr.clips)) {
      issues.push({ path: `${tPtr}.clips`, code: 'TYPE', message: 'track.clips must be an array' });
      return;
    }
    (tr.clips || []).forEach((clip, ci) => {
      const cPtr = `${tPtr}.clips[${ci}]`;
      if (clip?.clipId) {
        if (seenClipIds.has(clip.clipId)) {
          issues.push({ path: `${cPtr}.clipId`, code: 'DUPLICATE_ID', message: `Duplicate clipId "${clip.clipId}"` });
        }
        seenClipIds.add(clip.clipId);
      }
      validateCelClipSemantics(clip, cPtr, issues);
    });
  });
}

function validateCharacterRigSemantics(rigSpec, ptr, issues) {
  validateNode(rigSpec, SCHEMAS.character_rig_2d, ptr, issues);
  if (!rigSpec || typeof rigSpec !== 'object') return;
  if (rigSpec.skeleton) {
    validateNode(rigSpec.skeleton, SCHEMAS.skeleton_def, `${ptr}.skeleton`, issues);
    if (Array.isArray(rigSpec.skeleton.bones)) {
      validateUniqueIds(rigSpec.skeleton.bones, 'id', `${ptr}.skeleton.bones`, issues);
      rigSpec.skeleton.bones.forEach((b, i) => validateNode(b, SCHEMAS.bone_def, `${ptr}.skeleton.bones[${i}]`, issues));
    }
    if (Array.isArray(rigSpec.skeleton.ikChains)) {
      validateUniqueIds(rigSpec.skeleton.ikChains, 'id', `${ptr}.skeleton.ikChains`, issues);
      rigSpec.skeleton.ikChains.forEach((c, i) => validateNode(c, SCHEMAS.ik_chain_def, `${ptr}.skeleton.ikChains[${i}]`, issues));
    }
  }
  if (Array.isArray(rigSpec.meshes)) {
    validateUniqueIds(rigSpec.meshes, 'meshId', `${ptr}.meshes`, issues);
    rigSpec.meshes.forEach((m, i) => validateNode(m, SCHEMAS.mesh_2d, `${ptr}.meshes[${i}]`, issues));
  }
  if (Array.isArray(rigSpec.slots)) {
    validateUniqueIds(rigSpec.slots, 'slotId', `${ptr}.slots`, issues);
    rigSpec.slots.forEach((s, i) => {
      validateNode(s, SCHEMAS.rig_slot_def, `${ptr}.slots[${i}]`, issues);
      if (s?.celClip) validateCelClipSemantics(s.celClip, `${ptr}.slots[${i}].celClip`, issues);
    });
  }
  if (rigSpec.hybridCelClip) {
    validateCelClipSemantics(rigSpec.hybridCelClip, `${ptr}.hybridCelClip`, issues);
  }
  if (rigSpec.facialRig) {
    validateNode(rigSpec.facialRig, SCHEMAS.facial_rig_2d, `${ptr}.facialRig`, issues);
  }
  if (rigSpec.visemeTrack) {
    validateNode(rigSpec.visemeTrack, SCHEMAS.viseme_track, `${ptr}.visemeTrack`, issues);
  }
}

export function validateDocument(schemaName, doc, { throwOnError = true } = {}) {
  const schema = SCHEMAS[schemaName];
  if (!schema) throw new Error(`Unknown schema "${schemaName}"`);
  const issues = [];
  validateNode(doc, schema, '$', issues);

  if (schemaName === 'viseme_track' && doc?.events) {
    doc.events.forEach((ev, idx) => {
      if (ev && Number.isInteger(ev.startFrame) && Number.isInteger(ev.endFrame) && ev.endFrame <= ev.startFrame) {
        issues.push({ path: `$.events[${idx}].endFrame`, code: 'INVALID_EVENT_RANGE', message: `endFrame (${ev.endFrame}) must exceed startFrame (${ev.startFrame})` });
      }
    });
  }

  if (schemaName === 'sprite_atlas' && doc) {
    validateSpriteAtlasSemantics(doc, '$', issues);
  }
  if (schemaName === 'animation_eval' && doc) {
    if (doc.interpolation === 'cubic_bezier') {
      validateCubicBezierControls(doc.cubicBezier, '$.cubicBezier', issues);
    }
  }
  if (schemaName === 'character_animation' && doc) {
    validateLayerOrCharAnimation(doc, '$', issues);
  }
  if (schemaName === 'cel_frame' && doc) {
    validateCelFrameSemantics(doc, '$', issues);
  }
  if (schemaName === 'cel_clip' && doc) {
    validateCelClipSemantics(doc, '$', issues);
  }
  if (schemaName === 'cel_xsheet' && doc) {
    validateCelXSheetSemantics(doc, '$', issues);
  }
  if (schemaName === 'character_rig_2d' && doc) {
    validateCharacterRigSemantics(doc, '$', issues);
  }
  if (schemaName === 'asset_record' && doc?.atlas) {
    validateSpriteAtlasSemantics(doc.atlas, '$.atlas', issues);
  }
  if (schemaName === 'script' && doc) {
    validateUniqueIds(doc.characters, 'character_id', '$.characters', issues);
    validateUniqueIds(doc.environments, 'environment_id', '$.environments', issues);
    validateUniqueIds(doc.beats, 'beat_id', '$.beats', issues);
  }
  if (schemaName === 'storyboard' && doc?.scenes) {
    validateUniqueIds(doc.scenes, 'scene_id', '$.scenes', issues);
    doc.scenes.forEach((sc, i) => validateUniqueIds(sc.shots, 'shot_id', `$.scenes[${i}].shots`, issues));
  }
  if (schemaName === 'visual_bible' && doc) {
    validateUniqueIds(doc.characters, 'character_id', '$.characters', issues);
    validateUniqueIds(doc.environments, 'environment_id', '$.environments', issues);
  }
  if (schemaName === 'shot' && doc) {
    (doc.layers || []).forEach((l, j) => validateLayerOrCharAnimation(l, `$.layers[${j}]`, issues));
    (doc.character_positioning || []).forEach((cp, j) => validateLayerOrCharAnimation(cp, `$.character_positioning[${j}]`, issues));
    if (doc.xsheet) validateCelXSheetSemantics(doc.xsheet, '$.xsheet', issues);
    if (doc.visemeTrack) validateNode(doc.visemeTrack, SCHEMAS.viseme_track, '$.visemeTrack', issues);
  }
  if (schemaName === 'scene' && doc) {
    (doc.layers || []).forEach((l, j) => validateLayerOrCharAnimation(l, `$.layers[${j}]`, issues));
    if (doc.xsheet) validateCelXSheetSemantics(doc.xsheet, '$.xsheet', issues);
    if (Array.isArray(doc.shots)) {
      validateUniqueIds(doc.shots, 'shot_id', '$.shots', issues);
      doc.shots.forEach((sh, i) => {
        validateNode(sh, SCHEMAS.shot, `$.shots[${i}]`, issues);
        (sh?.layers || []).forEach((l, j) => validateLayerOrCharAnimation(l, `$.shots[${i}].layers[${j}]`, issues));
        (sh?.character_positioning || []).forEach((cp, j) => validateLayerOrCharAnimation(cp, `$.shots[${i}].character_positioning[${j}]`, issues));
        if (sh?.xsheet) validateCelXSheetSemantics(sh.xsheet, `$.shots[${i}].xsheet`, issues);
        if (sh?.visemeTrack) validateNode(sh.visemeTrack, SCHEMAS.viseme_track, `$.shots[${i}].visemeTrack`, issues);
      });
    }
  }
  if (schemaName === 'asset_manifest' && Array.isArray(doc?.assets)) {
    validateUniqueIds(doc.assets, 'asset_id', '$.assets', issues);
    doc.assets.forEach((a, i) => {
      validateNode(a, SCHEMAS.asset_record, `$.assets[${i}]`, issues);
      if (a?.atlas) validateSpriteAtlasSemantics(a.atlas, `$.assets[${i}].atlas`, issues);
    });
  }

  const valid = issues.length === 0;
  if (!valid && throwOnError) {
    throw new ValidationError(`${schemaName} schema validation failed (${issues.length} issue(s)): ${issues[0].path}: ${issues[0].message}`, issues);
  }
  return { valid, issues };
}

export function exportSchemaFiles(targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    atomicWriteJson(path.join(targetDir, `${name}.schema.json`), schema);
  }
}
