import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { playPopSound } from '../utils/sound';

interface HeroKid3DProps {
  onBubbleAction: (action: 'upload' | 'sample-geo' | 'sample-sales' | 'dashboard') => void;
}

const _vec2 = new THREE.Vector2();

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 122);
  grad.addColorStop(0, 'rgba(15, 23, 42, 0.34)');
  grad.addColorStop(0.55, 'rgba(249, 115, 22, 0.12)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTabletScreenTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, 256, 192);

  // Header bar
  ctx.fillStyle = '#065F46';
  ctx.fillRect(14, 14, 228, 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 12px sans-serif';
  ctx.fillText('INSIGHTFORGE LIVE', 22, 30);

  // Orange & emerald mini chart bars
  const bars = [48, 86, 68, 112, 94, 126];
  bars.forEach((h, i) => {
    ctx.fillStyle = i % 2 === 0 ? '#F97316' : '#10B981';
    ctx.fillRect(22 + i * 36, 168 - h, 22, h);
  });

  // Trend line
  ctx.strokeStyle = '#FDBA74';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(28, 128);
  ctx.lineTo(68, 92);
  ctx.lineTo(104, 108);
  ctx.lineTo(140, 62);
  ctx.lineTo(176, 78);
  ctx.lineTo(212, 48);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBubbleLabelTexture(title: string, accentHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 256, 256);

  // Soft glossy gradient ring
  const grad = ctx.createRadialGradient(90, 82, 16, 128, 128, 126);
  grad.addColorStop(0, '#FFFFFF');
  grad.addColorStop(0.65, '#FFF7ED');
  grad.addColorStop(1, accentHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 30px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, 128, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function HeroKid3D({ onBubbleAction }: HeroKid3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const actionRef = useRef(onBubbleAction);
  actionRef.current = onBubbleAction;
  const [activeHint, setActiveHint] = useState<string>('Click the 3D analyst or orbiting orange bubbles');
  const [cameraPreset, setCameraPreset] = useState<'front' | 'orbit' | 'closeup'>('front');
  const presetRef = useRef<'front' | 'orbit' | 'closeup'>('front');
  const waveTriggerRef = useRef<() => void>(() => {});

  useEffect(() => {
    presetRef.current = cameraPreset;
  }, [cameraPreset]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 440;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#FFF8F1');
    scene.fog = new THREE.Fog('#FFF8F1', 9, 22);

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 40);
    camera.position.set(0.35, 1.95, 5.25);
    camera.lookAt(0, 1.35, 0);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // Studio environment reflection
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // 3-point warm/cool studio lighting
    const hemi = new THREE.HemisphereLight('#FFFBEB', '#FED7AA', 0.95);
    hemi.position.set(0, 8, 0);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#FFF7ED', 2.2);
    keyLight.position.set(3.5, 6.2, 4.8);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 16;
    keyLight.shadow.camera.left = -3.5;
    keyLight.shadow.camera.right = 3.5;
    keyLight.shadow.camera.top = 3.5;
    keyLight.shadow.camera.bottom = -3.5;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#FB923C', 1.4);
    rimLight.position.set(-4.0, 3.6, -3.5);
    scene.add(rimLight);

    const emeraldBounce = new THREE.PointLight('#10B981', 1.1, 10);
    emeraldBounce.position.set(2.2, 1.4, -1.8);
    scene.add(emeraldBounce);

    // Materials library (varied roughness >= 0.25 & metalness)
    const matWhiteGloss = new THREE.MeshPhysicalMaterial({
      color: '#FFFFFF',
      roughness: 0.22,
      metalness: 0.05,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
    });
    const matOrangeHoodie = new THREE.MeshStandardMaterial({
      color: '#F97316',
      roughness: 0.62,
      metalness: 0.04,
    });
    const matEmeraldTrim = new THREE.MeshPhysicalMaterial({
      color: '#065F46',
      roughness: 0.28,
      metalness: 0.18,
      clearcoat: 0.6,
    });
    const matSkin = new THREE.MeshStandardMaterial({
      color: '#F5C49E',
      roughness: 0.58,
      metalness: 0.02,
    });
    const matHair = new THREE.MeshStandardMaterial({
      color: '#292524',
      roughness: 0.78,
      metalness: 0.05,
    });
    const matSlatePants = new THREE.MeshStandardMaterial({
      color: '#1E293B',
      roughness: 0.72,
      metalness: 0.06,
    });
    const matVisor = new THREE.MeshPhysicalMaterial({
      color: '#10B981',
      roughness: 0.08,
      metalness: 0.1,
      transparent: true,
      opacity: 0.58,
      clearcoat: 1.0,
    });
    const matDarkEye = new THREE.MeshStandardMaterial({
      color: '#0F172A',
      roughness: 0.18,
      metalness: 0.1,
    });
    const tabletScreenTex = createTabletScreenTexture();
    tabletScreenTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const matTabletScreen = new THREE.MeshStandardMaterial({
      map: tabletScreenTex,
      emissiveMap: tabletScreenTex,
      emissive: new THREE.Color('#FFFFFF'),
      emissiveIntensity: 0.55,
      roughness: 0.2,
    });

    // Studio ground disc + orange glowing ring + contact shadow
    const studioGroup = new THREE.Group();
    scene.add(studioGroup);

    const floorGeo = new THREE.CylinderGeometry(3.8, 4.1, 0.16, 48);
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      roughness: 0.35,
      metalness: 0.05,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.y = -0.08;
    floorMesh.receiveShadow = true;
    studioGroup.add(floorMesh);

    const pedestalRingGeo = new THREE.TorusGeometry(1.15, 0.055, 20, 64);
    const pedestalRingMesh = new THREE.Mesh(pedestalRingGeo, matOrangeHoodie);
    pedestalRingMesh.rotation.x = Math.PI / 2;
    pedestalRingMesh.position.y = 0.025;
    studioGroup.add(pedestalRingMesh);

    const shadowTex = createContactShadowTexture();
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.1, 2.1),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.7,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.015;
    studioGroup.add(shadowPlane);

    // Decorative background soft orange/white 3D bubbles (InstancedMesh)
    const bgBubbleGeo = new THREE.SphereGeometry(1, 24, 24);
    const bgBubbleMat = new THREE.MeshPhysicalMaterial({
      color: '#FDBA74',
      roughness: 0.18,
      metalness: 0.04,
      clearcoat: 0.9,
      transparent: true,
      opacity: 0.55,
    });
    const bgBubbles = new THREE.InstancedMesh(bgBubbleGeo, bgBubbleMat, 26);
    const dummy = new THREE.Object3D();
    const bgPalette = [
      new THREE.Color('#F97316'),
      new THREE.Color('#FDBA74'),
      new THREE.Color('#FFFFFF'),
      new THREE.Color('#34D399'),
    ];
    for (let i = 0; i < 26; i++) {
      const angle = (i / 26) * Math.PI * 2;
      const radius = 2.6 + (i % 4) * 0.65;
      dummy.position.set(
        Math.cos(angle) * radius,
        0.4 + ((i * 0.43) % 2.8),
        Math.sin(angle) * radius - 1.2
      );
      const s = 0.08 + (i % 5) * 0.045;
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      bgBubbles.setMatrixAt(i, dummy.matrix);
      bgBubbles.setColorAt(i, bgPalette[i % bgPalette.length]);
    }
    bgBubbles.computeBoundingSphere();
    scene.add(bgBubbles);

    // === Composite Multi-Part 3D Kid Analyst Character (bottom-center pivot y=0) ===
    const kidRoot = new THREE.Group();
    kidRoot.position.set(0, 0, 0);
    scene.add(kidRoot);

    // Left & Right Sneakers (y=0..0.16)
    const buildSneaker = (x: number) => {
      const shoe = new THREE.Group();
      shoe.position.set(x, 0, 0.06);
      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.07, 0.36), matOrangeHoodie);
      sole.position.y = 0.035;
      sole.castShadow = true;
      const upper = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.11, 0.30), matWhiteGloss);
      upper.position.set(0, 0.11, -0.02);
      upper.castShadow = true;
      const tongue = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 12), matWhiteGloss);
      tongue.position.set(0, 0.13, 0.11);
      tongue.scale.set(1, 0.65, 1.1);
      shoe.add(sole, upper, tongue);
      return shoe;
    };
    kidRoot.add(buildSneaker(-0.22), buildSneaker(0.22));

    // Legs (y=0.16..0.78)
    const legGeo = new THREE.CapsuleGeometry(0.11, 0.42, 8, 16);
    const leftLeg = new THREE.Mesh(legGeo, matSlatePants);
    leftLeg.position.set(-0.22, 0.46, 0);
    leftLeg.castShadow = true;
    const rightLeg = new THREE.Mesh(legGeo, matSlatePants);
    rightLeg.position.set(0.22, 0.46, 0);
    rightLeg.castShadow = true;
    kidRoot.add(leftLeg, rightLeg);

    // Upper Body Group (for breathing + cursor tracking tilt)
    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(0, 0.78, 0);
    kidRoot.add(torsoGroup);

    // Puffer Hoodie Torso (Orange primary + White front panel + Emerald collar)
    const torsoCore = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.42, 12, 24), matOrangeHoodie);
    torsoCore.position.y = 0.38;
    torsoCore.scale.set(1.06, 1.0, 0.85);
    torsoCore.castShadow = true;
    torsoGroup.add(torsoCore);

    const chestPanel = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.40, 0.12), matWhiteGloss);
    chestPanel.position.set(0, 0.38, 0.25);
    chestPanel.castShadow = true;
    torsoGroup.add(chestPanel);

    const badgeEmblem = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.03, 20), matEmeraldTrim);
    badgeEmblem.rotation.x = Math.PI / 2;
    badgeEmblem.position.set(0.11, 0.46, 0.32);
    torsoGroup.add(badgeEmblem);

    const hoodieCollar = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.075, 14, 28), matWhiteGloss);
    hoodieCollar.rotation.x = Math.PI / 2 + 0.15;
    hoodieCollar.position.set(0, 0.72, -0.02);
    torsoGroup.add(hoodieCollar);

    // Left Arm (interactive waving arm)
    const leftShoulder = new THREE.Group();
    leftShoulder.position.set(-0.42, 0.62, 0);
    torsoGroup.add(leftShoulder);

    const leftArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.38, 8, 16), matOrangeHoodie);
    leftArmMesh.position.set(0, -0.20, 0.04);
    leftArmMesh.castShadow = true;
    const leftCuff = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.07, 16), matWhiteGloss);
    leftCuff.position.set(0, -0.39, 0.04);
    const leftHand = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 16), matSkin);
    leftHand.position.set(0, -0.47, 0.04);
    leftShoulder.add(leftArmMesh, leftCuff, leftHand);
    leftShoulder.rotation.z = -0.35;

    // Right Arm holding Holographic Analytics Tablet
    const rightShoulder = new THREE.Group();
    rightShoulder.position.set(0.42, 0.62, 0);
    torsoGroup.add(rightShoulder);

    const rightArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.36, 8, 16), matOrangeHoodie);
    rightArmMesh.position.set(0.04, -0.17, 0.14);
    rightArmMesh.rotation.x = -0.68;
    rightArmMesh.castShadow = true;
    const rightHand = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 16), matSkin);
    rightHand.position.set(0.06, -0.30, 0.34);

    // Mini 3D Analytics Tablet
    const tabletGroup = new THREE.Group();
    tabletGroup.position.set(0.04, -0.24, 0.50);
    tabletGroup.rotation.set(-0.45, -0.32, 0.08);
    const tabletFrame = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.34, 0.035), matWhiteGloss);
    const tabletScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.41, 0.29), matTabletScreen);
    tabletScreen.position.z = 0.019;
    tabletGroup.add(tabletFrame, tabletScreen);

    rightShoulder.add(rightArmMesh, rightHand, tabletGroup);

    // Head Group (tracking mouse + blinking eyes)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.92, 0);
    torsoGroup.add(headGroup);

    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.33, 28, 28), matSkin);
    headMesh.position.y = 0.24;
    headMesh.scale.set(1.02, 1.05, 0.98);
    headMesh.castShadow = true;
    headGroup.add(headMesh);

    // Ears
    const earGeo = new THREE.SphereGeometry(0.075, 14, 14);
    const leftEar = new THREE.Mesh(earGeo, matSkin);
    leftEar.position.set(-0.33, 0.23, 0);
    const rightEar = new THREE.Mesh(earGeo, matSkin);
    rightEar.position.set(0.33, 0.23, 0);
    headGroup.add(leftEar, rightEar);

    // Sculpted Hair Crown + Front Swoop
    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.345, 24, 20, 0, Math.PI * 2, 0, Math.PI * 0.58), matHair);
    hairCap.position.set(0, 0.26, -0.02);
    hairCap.rotation.x = -0.22;
    const hairTuft1 = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.24, 14), matHair);
    hairTuft1.position.set(-0.08, 0.56, 0.16);
    hairTuft1.rotation.set(0.55, 0, 0.32);
    const hairTuft2 = new THREE.Mesh(new THREE.ConeGeometry(0.10, 0.20, 14), matHair);
    hairTuft2.position.set(0.10, 0.54, 0.18);
    hairTuft2.rotation.set(0.6, 0, -0.28);
    headGroup.add(hairCap, hairTuft1, hairTuft2);

    // Eyes + Specular Highlights + Smart Emerald Visor
    const eyeGeo = new THREE.SphereGeometry(0.042, 14, 14);
    const leftEye = new THREE.Mesh(eyeGeo, matDarkEye);
    leftEye.position.set(-0.11, 0.25, 0.29);
    const rightEye = new THREE.Mesh(eyeGeo, matDarkEye);
    rightEye.position.set(0.11, 0.25, 0.29);
    headGroup.add(leftEye, rightEye);

    const visorBridge = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.13, 0.04), matVisor);
    visorBridge.position.set(0, 0.26, 0.34);
    const visorFrame = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.015, 10, 24), matEmeraldTrim);
    const visorFrameL = visorFrame.clone();
    visorFrameL.position.set(-0.12, 0.26, 0.345);
    const visorFrameR = visorFrame.clone();
    visorFrameR.position.set(0.12, 0.26, 0.345);
    headGroup.add(visorBridge, visorFrameL, visorFrameR);

    // Smile arc
    const smile = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.014, 10, 20, Math.PI), matDarkEye);
    smile.rotation.z = Math.PI;
    smile.position.set(0, 0.14, 0.31);
    headGroup.add(smile);

    // === Interactive Orbiting Orange & White Data Bubbles ===
    interface OrbitBubble {
      group: THREE.Group;
      mesh: THREE.Mesh;
      action: 'upload' | 'sample-geo' | 'sample-sales' | 'dashboard';
      hint: string;
      baseAngle: number;
      radius: number;
      baseY: number;
      speed: number;
    }

    const bubbleDefs: Array<{
      label: string;
      accent: string;
      action: OrbitBubble['action'];
      hint: string;
      angle: number;
      radius: number;
      y: number;
    }> = [
      {
        label: 'UPLOAD',
        accent: '#F97316',
        action: 'upload',
        hint: 'Click to upload CSV, Excel, PDF, Word, or Image',
        angle: -0.9,
        radius: 1.65,
        y: 1.95,
      },
      {
        label: 'GEO MAP',
        accent: '#10B981',
        action: 'sample-geo',
        hint: 'Click to launch real Geospatial Map & Dashboard',
        angle: 0.75,
        radius: 1.75,
        y: 2.15,
      },
      {
        label: 'SALES AI',
        accent: '#F97316',
        action: 'sample-sales',
        hint: 'Click to analyze Regional Sales + Correlations',
        angle: 2.35,
        radius: 1.68,
        y: 1.45,
      },
      {
        label: 'CHARTS',
        accent: '#EA580C',
        action: 'dashboard',
        hint: 'Click to jump straight to Interactive Dashboard',
        angle: -2.4,
        radius: 1.55,
        y: 1.35,
      },
    ];

    const orbitBubbles: OrbitBubble[] = [];
    const clickableMeshes: THREE.Object3D[] = [kidRoot];

    for (const def of bubbleDefs) {
      const bGroup = new THREE.Group();
      const tex = createBubbleLabelTexture(def.label, def.accent);
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      const bMat = new THREE.MeshPhysicalMaterial({
        map: tex,
        roughness: 0.14,
        metalness: 0.06,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      });
      const bMesh = new THREE.Mesh(new THREE.SphereGeometry(0.28, 28, 28), bMat);
      bMesh.rotation.y = -Math.PI / 2;
      bMesh.castShadow = true;
      bMesh.userData = { bubbleAction: def.action, hint: def.hint };

      // Outer glossy orange glass shell
      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(0.33, 24, 24),
        new THREE.MeshPhysicalMaterial({
          color: def.accent,
          transparent: true,
          opacity: 0.18,
          roughness: 0.05,
          depthWrite: false,
        })
      );
      bGroup.add(bMesh, halo);
      scene.add(bGroup);
      clickableMeshes.push(bMesh);

      orbitBubbles.push({
        group: bGroup,
        mesh: bMesh,
        action: def.action,
        hint: def.hint,
        baseAngle: def.angle,
        radius: def.radius,
        baseY: def.y,
        speed: 0.24,
      });
    }

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Pointer tracking & Raycaster
    const raycaster = new THREE.Raycaster();
    let pointerX = 0;
    let pointerY = 0;
    let hoveredAction: string | null = null;
    let waveTimer = 1.4; // Initial cheerful greeting wave on landing!
    let bounceBoost = 0;

    waveTriggerRef.current = () => {
      waveTimer = 1.8;
      bounceBoost = 0.14;
    };

    const handlePointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _vec2.set(pointerX, pointerY);

      raycaster.setFromCamera(_vec2, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, true);
      if (hits.length > 0) {
        let obj: THREE.Object3D | null = hits[0].object;
        let foundHint: string | null = null;
        while (obj) {
          if (obj.userData?.hint) {
            foundHint = String(obj.userData.hint);
            hoveredAction = String(obj.userData.bubbleAction ?? 'kid');
            break;
          }
          obj = obj.parent;
        }
        if (!foundHint) {
          foundHint = 'Click the 3D Analyst to wave & explore!';
          hoveredAction = 'kid';
        }
        setActiveHint(foundHint);
        renderer.domElement.style.cursor = 'pointer';
      } else {
        if (hoveredAction !== null) {
          hoveredAction = null;
          setActiveHint('Click the 3D analyst or orbiting orange bubbles');
          renderer.domElement.style.cursor = 'default';
        }
      }
    };

    const handleClick = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      _vec2.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(_vec2, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, true);
      if (hits.length > 0) {
        playPopSound();
        waveTimer = 1.9;
        bounceBoost = 0.16;

        let obj: THREE.Object3D | null = hits[0].object;
        while (obj) {
          if (obj.userData?.bubbleAction) {
            actionRef.current(obj.userData.bubbleAction as OrbitBubble['action']);
            break;
          }
          obj = obj.parent;
        }
      }
    };

    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('click', handleClick);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 640;
      const h = container.clientHeight || 440;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    // Animation loop with software WebGL pacing
    let frameId = 0;
    let disposed = false;
    const clock = new THREE.Clock();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const tick = () => {
      if (disposed) return;
      const dt = Math.min(clock.getDelta(), 0.05);
      const elapsed = clock.getElapsedTime();

      // Breathing & bounce
      bounceBoost = THREE.MathUtils.damp(bounceBoost, 0, 7, dt);
      kidRoot.position.y = bounceBoost * Math.abs(Math.sin(elapsed * 9));
      torsoGroup.position.y = 0.78 + Math.sin(elapsed * 2.2) * 0.015;

      // Smooth cursor head & torso tracking
      const targetYaw = THREE.MathUtils.clamp(pointerX * 0.42, -0.5, 0.5);
      const targetPitch = THREE.MathUtils.clamp(-pointerY * 0.18, -0.25, 0.25);
      headGroup.rotation.y = THREE.MathUtils.damp(headGroup.rotation.y, targetYaw, 6, dt);
      headGroup.rotation.x = THREE.MathUtils.damp(headGroup.rotation.x, targetPitch, 6, dt);
      torsoGroup.rotation.y = THREE.MathUtils.damp(torsoGroup.rotation.y, targetYaw * 0.35, 5, dt);

      // Blink every ~3.5s
      const blinkPhase = elapsed % 3.6;
      const eyeScaleY = blinkPhase > 3.45 ? 0.12 : 1.0;
      leftEye.scale.y = eyeScaleY;
      rightEye.scale.y = eyeScaleY;

      // Enthusiastic wave on landing or click
      if (waveTimer > 0) {
        waveTimer = Math.max(0, waveTimer - dt);
        const targetZ = -2.35 + Math.sin(elapsed * 12) * 0.32;
        leftShoulder.rotation.z = THREE.MathUtils.damp(leftShoulder.rotation.z, targetZ, 12, dt);
      } else {
        const idleZ = -0.35 + Math.sin(elapsed * 1.8) * 0.06;
        leftShoulder.rotation.z = THREE.MathUtils.damp(leftShoulder.rotation.z, idleZ, 6, dt);
      }

      // Orbiting interactive bubbles
      orbitBubbles.forEach((b, idx) => {
        const a = b.baseAngle + elapsed * b.speed;
        b.group.position.set(
          Math.cos(a) * b.radius,
          b.baseY + Math.sin(elapsed * 1.9 + idx * 1.5) * 0.16,
          Math.sin(a) * b.radius * 0.72
        );
        b.group.lookAt(camera.position);
        const isHov = hoveredAction === b.action;
        const targetScale = isHov ? 1.18 : 1.0;
        const nextS = THREE.MathUtils.damp(b.group.scale.x, targetScale, 8, dt);
        b.group.scale.setScalar(nextS);
      });

      // Camera preset damping
      let camTargetX = 0.35;
      let camTargetY = 1.95;
      let camTargetZ = 5.25;
      if (presetRef.current === 'orbit') {
        camTargetX = Math.sin(elapsed * 0.4) * 2.2;
        camTargetY = 2.15;
        camTargetZ = 4.9;
      } else if (presetRef.current === 'closeup') {
        camTargetX = 0.15;
        camTargetY = 1.85;
        camTargetZ = 3.6;
      }
      camera.position.x = THREE.MathUtils.damp(camera.position.x, camTargetX, 4, dt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, camTargetY, 4, dt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, camTargetZ, 4, dt);
      camera.lookAt(0, 1.35, 0);

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('click', handleClick);

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry.dispose();
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => m.dispose());
          } else {
            mesh.material.dispose();
          }
        }
      });
      tabletScreenTex.dispose();
      shadowTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div className="relative w-full h-[420px] lg:h-[460px] rounded-[28px] overflow-hidden border border-orange-200/80 bg-[#FFF8F1] shadow-[0_24px_60px_-20px_rgba(249,115,22,0.28)]">
      {/* Isolated WebGL mount container */}
      <div ref={mountRef} className="w-full h-full" />

      {/* Minimal top-left hint (solid semi-opaque surface, no backdrop-filter over WebGL) */}
      <div className="pointer-events-none absolute top-4 left-4 rounded-2xl bg-white/95 px-3.5 py-2 border border-orange-200/80 shadow-xs">
        <p className="text-xs font-medium text-slate-800">{activeHint}</p>
      </div>

      {/* Unified bottom control dock (solid rgba surface, no backdrop-filter over WebGL) */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full bg-white/95 p-1.5 border border-orange-200/90 shadow-md">
        {(['front', 'orbit', 'closeup'] as const).map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => {
              playPopSound();
              setCameraPreset(preset);
            }}
            className={`px-3 py-1 rounded-full text-xs font-medium capitalize whitespace-nowrap cursor-pointer transition-colors ${
              cameraPreset === preset
                ? 'bg-[#F97316] text-white'
                : 'text-slate-700 hover:bg-orange-50'
            }`}
          >
            {preset === 'closeup' ? 'Close-Up' : preset}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            playPopSound();
            waveTriggerRef.current();
          }}
          className="px-3 py-1 rounded-full text-xs font-medium bg-[#065F46] text-white hover:bg-[#047857] whitespace-nowrap cursor-pointer transition-colors"
        >
          Wave
        </button>
      </div>
    </div>
  );
}
