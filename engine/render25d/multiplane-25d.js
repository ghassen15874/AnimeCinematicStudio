import { computeDepthOfFieldBlur } from '../camera/camera-controller.js';
import { deepFreeze } from '../core/freeze.js';

/**
 * Real 2.5D Multi-Plane Perspective Projection Engine.
 * Resolution-independent yaw/pitch shifting + unified optical focal-length DOF calculation.
 */
export class MultiPlane25D {
  constructor(options = {}) {
    this.width = options.width ?? 3840;
    this.height = options.height ?? 2160;
    this.nearClip = options.nearClip ?? 0.5;
    this.parallaxStrength = options.parallaxStrength ?? 1.0;
  }

  project(evaluatedLayers, camState) {
    const f = camState.focalLength || 50;
    const refZ = f;
    // Normalized angular viewport displacement independent of render resolution
    const yawSpanPx = this.width * 0.45;
    const pitchSpanPx = this.height * 0.8;

    const projected = evaluatedLayers.map(layer => {
      const planeDistance = (refZ - camState.dollyZ) - layer.depthZ;
      const culled = !layer.visible || planeDistance <= this.nearClip;

      if (culled) {
        return {
          ...layer,
          projected: {
            culled: true,
            screenX: 0,
            screenY: 0,
            scaleX: 0,
            scaleY: 0,
            rotationDeg: 0,
            blurPx: 0,
            parallaxRatio: 0,
            planeDistance,
            cssTransform: 'scale(0)'
          }
        };
      }

      const perspScale = (refZ / planeDistance) * camState.zoom;
      const parallaxRatio = (refZ / planeDistance) * (layer.parallaxFactor ?? 1) * this.parallaxStrength;

      const yawShift = Math.tan((camState.yawDeg * Math.PI) / 180) * yawSpanPx * (f / 50) * parallaxRatio;
      const pitchShift = Math.tan((camState.pitchDeg * Math.PI) / 180) * pitchSpanPx * (f / 50) * parallaxRatio;

      const screenX = layer.transform.x - camState.effectivePanX * parallaxRatio - yawShift;
      const screenY = layer.transform.y - camState.effectivePanY * parallaxRatio - pitchShift;
      const scaleX = layer.transform.scaleX * perspScale;
      const scaleY = layer.transform.scaleY * perspScale;
      const rotationDeg = layer.transform.rotationDeg + camState.effectiveRollDeg;

      const blurPx = computeDepthOfFieldBlur(
        layer.depthZ,
        camState.dollyZ,
        camState.focusDistance,
        camState.aperture,
        14,
        f
      );

      // Aerial perspective separation for distant planes (depthZ <= -15) keeping characters crisp
      const aerialHaze = layer.depthZ <= -15
        ? Number(Math.min(0.22, Math.max(0, (-layer.depthZ - 15) / 85)).toFixed(4))
        : 0;

      const cssTransform = `translate3d(${screenX.toFixed(2)}px, ${screenY.toFixed(2)}px, 0px) rotate(${rotationDeg.toFixed(3)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;

      return {
        ...layer,
        projected: {
          culled: false,
          screenX: Number(screenX.toFixed(3)),
          screenY: Number(screenY.toFixed(3)),
          scaleX: Number(scaleX.toFixed(5)),
          scaleY: Number(scaleY.toFixed(5)),
          rotationDeg: Number(rotationDeg.toFixed(4)),
          blurPx,
          aerialHaze,
          parallaxRatio: Number(parallaxRatio.toFixed(5)),
          planeDistance: Number(planeDistance.toFixed(4)),
          cssTransform
        }
      };
    });

    projected.sort((a, b) => a.depthZ - b.depthZ || a.zIndex - b.zIndex);
    return deepFreeze(projected);
  }
}
