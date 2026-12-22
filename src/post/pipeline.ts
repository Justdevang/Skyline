/**
 * Post-processing graph (TSL / RenderPipeline):
 *
 *   scene pass (MRT: colour, packed normals, metal/rough, velocity, depth)
 *     → GTAO (multiplied into the beauty)            [quality: ao]
 *     → + SSR (wet deck, glass towers)               [quality: ssr]
 *     → TRAA (temporal reprojection AA)
 *     → + screen-space sun shafts (radial blur of the un-occluded sky around the sun)
 *     → + bloom + lens-flare ghosts                  [quality: bloom / lensflare]
 *     → motion blur scaled by camera turn speed      [setting]
 *     → depth of field                               [photo mode]
 *     → AgX tone mapping (renderOutput)
 *     → chromatic aberration → vignette → animated film grain [setting]
 */
import * as THREE from 'three/webgpu';
import {
	pass, mrt, output, normalView, metalness, roughness, velocity, vec2, vec3, vec4, float, uniform, sample, screenUV,
	packNormalToRGB, unpackRGBToNormal, renderOutput, convertToTexture, smoothstep, mix, length, step, max, clamp, int, Fn, luminance, screenSize, min, uv,
	getViewPosition, cameraProjectionMatrixInverse, dot, pow, normalize } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
// patched TRAA: runs at the scene's internal resolution (correct jitter + depth history)
// @ts-ignore - local JS copy of three's TRAANode
import { traa } from './traa.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { lensflare } from 'three/addons/tsl/display/LensflareNode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { radialBlur } from 'three/addons/tsl/display/radialBlur.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { film } from 'three/addons/tsl/display/FilmNode.js';
import { chromaticAberration } from 'three/addons/tsl/display/ChromaticAberrationNode.js';
import type { QualityPreset } from '../core/settings';
import { settings } from '../core/settings';
import { sunDirection } from '../world/layout';
import { todU } from '../world/tod';

export class Post {

	pipeline: THREE.RenderPipeline;
	sunUV = uniform( new THREE.Vector2( 0.5, 0.35 ) );
	sunVisible = uniform( 1 );
	shaftStrength = uniform( 0.7 );
	blurAmount = uniform( 0 );
	exposure = uniform( 0.7 );
	/** internal render scale (0.5–1) relative to the native output resolution */
	internalScale = 1;
	sharpen = uniform( 0.5 );
	private scenePass: any = null;
	private aoPass: any = null;
	private ssrPass: any = null;
	private beauty: any = null;
	private traaNode: any = null;
	private bloomU: any = null;
	private graph: any = null; // the output node being drawn
	private bloomLevel = 0.12;
	/** bloom strength from the time of day (neon-heavy at night) */
	setBloom( v: number ) { this.bloomLevel = v; if ( this.bloomU ) this.bloomU.value = v; }
	/** user exposure multiplier (photo mode) */
	exposureMul = uniform( 1 );
	focus = uniform( 12 );
	aperture = uniform( 2.5 );
	dofEnabled = false;
	private quality: QualityPreset;

	constructor( private renderer: THREE.WebGPURenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera, quality: QualityPreset ) {

		this.pipeline = new THREE.RenderPipeline( renderer );
		this.pipeline.outputColorTransform = false;
		this.quality = quality;
		this.build();

	}

	setQuality( q: QualityPreset ) { this.quality = q; this.build(); }

	/**
	 * Precompile the scene's materials through the scene pass itself: its render target, MRT outputs and
	 * sample count are part of each pipeline's key, so a plain `renderer.compileAsync( scene, camera )`
	 * builds pipelines the game never uses and every material compiles again on the first frames of play.
	 * Call after `build()` (and again after `setQuality()`, which builds a new scene pass).
	 */
	async compileAsync() { await this.scenePass?.compileAsync( this.renderer ); }

	/** Change the internal render scale without rebuilding the graph (dynamic resolution). */
	setInternalScale( s: number ) {

		this.internalScale = s;
		this.scenePass?.setResolutionScale( s );
		if ( this.aoPass ) this.aoPass.resolutionScale = 0.5 * s;
		if ( this.ssrPass ) this.ssrPass.resolutionScale = 0.5 * s;
		if ( typeof this.beauty?.setResolutionScale === 'function' ) this.beauty.setResolutionScale( s ); // a pass texture is already at internal scale
		if ( this.traaNode ) this.traaNode.resolutionScale = s;
		this.sharpen.value = THREE.MathUtils.clamp( 0.2 + ( 1 - s ) * 0.9, 0.2, 0.55 ); // gentle: strong sharpening re-introduces shimmer

	}

	/** Film grain is a uniform, so switching it compiles nothing. */
	private grainAmount = uniform( 0 );
	setGrain( on: boolean ) { this.grainAmount.value = on ? 0.025 : 0; }

	/**
	 * Free the render targets and materials of a graph that is no longer drawn. three.js doesn't do this when
	 * `outputNode` changes: every rebuild used to leave ~140 MB of textures behind. Only nodes that own GPU
	 * resources (passes, render-to-texture nodes) override dispose(); shared uniforms are left alone.
	 */
	private free( graph: any, extra: any[] ) {

		const owners = new Set<any>( extra.filter( Boolean ) );
		graph?.traverse( ( n: any ) => { if ( n.dispose !== THREE.Node.prototype.dispose ) owners.add( n ); } );
		owners.forEach( ( n ) => n.dispose() );

	}

	build() {

		const old = this.graph, oldPasses = [ this.scenePass, this.aoPass, this.ssrPass, this.beauty, this.traaNode ];
		this.aoPass = this.ssrPass = this.traaNode = this.bloomU = null; // presets without them must not keep the old ones
		const q = this.quality;
		const off = new URLSearchParams( location.search ); // debug: ?off-ssr&off-ao&off-shafts&off-bloom&off-traa
		const scenePass = pass( this.scene, this.camera );
		// temporal upscaling: the scene (and AO / SSR) render at an internal scale, TRAA reconstructs,
		// CAS sharpening restores detail, everything after runs at native output resolution
		scenePass.setResolutionScale( this.internalScale );
		this.scenePass = scenePass;
		scenePass.setMRT( mrt( {
			output,
			normal: packNormalToRGB( normalView ),
			metalrough: vec2( metalness, roughness ),
			velocity
		} ) );
		scenePass.getTexture( 'normal' ).type = THREE.UnsignedByteType;
		scenePass.getTexture( 'metalrough' ).type = THREE.UnsignedByteType;

		const color = scenePass.getTextureNode( 'output' );
		const depth = scenePass.getTextureNode( 'depth' );
		const vel = scenePass.getTextureNode( 'velocity' );
		const mr = scenePass.getTextureNode( 'metalrough' );
		const normalTex = scenePass.getTextureNode( 'normal' );
		const sceneNormal = sample( ( uv: any ) => unpackRGBToNormal( normalTex.sample( uv ) ) );

		let hdr: any = color;

		if ( q.ao && ! off.has( 'off-ao' ) ) {

			const aoPass: any = ao( depth, sceneNormal, this.camera );
			aoPass.resolutionScale = 0.5 * this.internalScale;
			this.aoPass = aoPass;
			aoPass.radius.value = 0.6;
			aoPass.samples.value = 12;
			const aoTex = aoPass.getTextureNode();
			hdr = vec4( hdr.rgb.mul( mix( float( 1 ), aoTex.sample( screenUV ).r, 0.85 ) ), hdr.a );

		}

		if ( q.ssr && ! off.has( 'off-ssr' ) ) {

			const ssrPass: any = ssr( color, depth, sceneNormal, {
				metalnessNode: mr.r, roughnessNode: mr.g, reflectNonMetals: true, camera: this.camera
			} );
			ssrPass.resolutionScale = 0.5 * this.internalScale;
			this.ssrPass = ssrPass;
			ssrPass.quality.value = q.ssrQuality;
			ssrPass.maxDistance.value = 90;
			ssrPass.thickness.value = 0.8;
			ssrPass.intensity && ( ssrPass.intensity.value = 1 );
			ssrPass.maxLuminance.value = 4; // a reflected neon tube may not outshine the tube itself after weighting
			// SSR returns a full-strength mirror image. Weight it like a real specular reflection: Schlick Fresnel
			// (dielectrics reflect ~4% head-on, metals and glass far more) times a gloss term, so dry asphalt barely
			// reflects, wet asphalt reflects at grazing angles and glass towers keep their mirror look. Unweighted,
			// the low-resolution reflections of thin neon lines sat on every surface and sparkled frame to frame.
			const suv = screenUV;
			const nV = normalize( sceneNormal.sample( suv ) );
			const pV = getViewPosition( suv, depth.sample( suv ).r, cameraProjectionMatrixInverse );
			const nDotV = max( dot( nV, normalize( pV.negate() ) ), 0 );
			const mrS = mr.sample( suv );
			const f0 = mix( float( 0.04 ), float( 0.8 ), mrS.r );
			const fresnel = f0.add( float( 1 ).sub( f0 ).mul( pow( float( 1 ).sub( nDotV ), 5 ) ) );
			const gloss = float( 1 ).sub( mrS.g ).pow( 2 );
			hdr = vec4( hdr.rgb.add( ssrPass.rgb.mul( fresnel.mul( gloss ) ) ), hdr.a );

		}

		// temporal AA on the lit HDR image
		// temporal AA on the lit HDR image, entirely at internal resolution; the resolved image is
		// then upsampled (bilinear) by the native-resolution passes below and sharpened by CAS
		const beauty: any = convertToTexture( hdr );
		if ( typeof beauty.setResolutionScale === 'function' ) beauty.setResolutionScale( this.internalScale );
		this.beauty = beauty;
		let img: any = hdr;
		if ( ! off.has( 'off-traa' ) ) {

			const t: any = traa( beauty, depth, vel, this.camera );
			t.resolutionScale = this.internalScale;
			this.traaNode = t;
			img = t;

		}

		// --- screen-space sun shafts: blur un-occluded bright sky radially toward the sun ---
		// Mask and 48-tap radial blur both render once per frame into quarter-size targets. Inline, the blur was
		// re-evaluated at full output resolution in every pass that read the image (bloom input, motion-blur input),
		// a cost that grows with the pixel ratio. Measured on an M4 Air: same image, a fraction of the work.
		const quv = uv(); // this mask's own target
		const skyMask = step( 0.99995, depth.sample( quv ).r );
		const near = smoothstep( 0.55, 0.0, length( quv.sub( this.sunUV ).mul( vec2( 1.6, 1 ) ) ) );
		const bright = clamp( luminance( color.sample( quv ).rgb ).sub( 1.5 ).div( 10 ), 0, 1 ); // 0..1 mask
		const occl: any = convertToTexture( vec4( vec3( bright.mul( skyMask ).mul( near ) ), 1 ), null, null, { resolutionScale: 0.25 } );
		const shafts: any = convertToTexture( radialBlur( occl, { center: this.sunUV, weight: float( 0.92 ), decay: float( 0.965 ), count: int( q.godraySamples ), exposure: float( 2.2 ) } ), null, null, { resolutionScale: 0.25 } );
		if ( ! off.has( 'off-shafts' ) ) img = img.add( vec4( shafts.sample( screenUV ).rgb.mul( todU.keyColor ).mul( this.shaftStrength ).mul( this.sunVisible ), 0 ) );

		if ( q.bloom && ! off.has( 'off-bloom' ) ) {

			// clamp what feeds bloom so the sky/sun disc doesn't flood the frame. A camera lens only blooms real light
			// sources: the threshold sits above lit surfaces (night bloom used to add ~50% to the whole frame's light)
			const bloomPass: any = bloom( img.min( vec4( 4 ) ), this.bloomLevel, 0.35, 1.8 ); // strength, radius, threshold (linear HDR)
			this.bloomU = bloomPass.strength;
			let withBloom: any = img.add( bloomPass );
			if ( q.lensflare ) {

				const flare: any = lensflare( bloomPass, {
					ghostTint: vec3( 0.9, 0.85, 0.8 ), threshold: float( 0.9 ), ghostSamples: float( 4 ), ghostSpacing: float( 0.25 ), ghostAttenuationFactor: float( 22 ), downSampleRatio: 4
				} );
				withBloom = withBloom.add( gaussianBlur( flare, null, 6 ).mul( 0.05 ) );

			}

			img = withBloom;

		}

		if ( settings.motionBlur ) img = motionBlur( convertToTexture( img ), vel.xy.mul( this.blurAmount ), int( 6 ) );

		if ( this.dofEnabled ) img = dof( img, scenePass.getViewZNode(), this.focus, this.aperture.mul( 2 ), this.aperture );

		// tone mapping + display transform
		let out: any = renderOutput( img.mul( this.exposure ).mul( this.exposureMul ) );

		// restrained photographic grade in display space: gentle S-curve, a touch of saturation,
		// neutral-cool shadows and clean highlights (a camera look, not a filter look)
		const g: any = out;
		const lum = luminance( g.rgb );
		let graded: any = mix( vec3( lum ), g.rgb, 1.06 );
		const sc = graded.clamp( 0, 1 );
		graded = mix( sc, sc.mul( sc ).mul( sc.mul( - 2 ).add( 3 ) ), 0.28 ); // smoothstep S-curve blend
		graded = mix( graded.mul( vec3( 0.97, 0.99, 1.03 ) ), graded, smoothstep( 0.2, 0.6, lum ) );
		out = vec4( graded.clamp( 0, 1 ), 1 );
		// contrast-adaptive sharpening (AMD CAS-style): unsharp mask clamped to the local min/max so it
		// never rings; strength follows how far below native the scene was rendered
		{

			const ldr: any = convertToTexture( out );
			const px = vec2( 1 ).div( screenSize );
			const c = ldr.sample( screenUV ).rgb;
			const n = ldr.sample( screenUV.add( vec2( 0, px.y.negate() ) ) ).rgb, s2 = ldr.sample( screenUV.add( vec2( 0, px.y ) ) ).rgb;
			const e = ldr.sample( screenUV.add( vec2( px.x, 0 ) ) ).rgb, w = ldr.sample( screenUV.add( vec2( px.x.negate(), 0 ) ) ).rgb;
			const mn = min( c, min( min( n, s2 ), min( e, w ) ) ), mx = max( c, max( max( n, s2 ), max( e, w ) ) );
			const avg = n.add( s2 ).add( e ).add( w ).mul( 0.25 );
			out = vec4( c.add( c.sub( avg ).mul( this.sharpen ) ).clamp( mn, mx ), 1 );

		}

		out = chromaticAberration( out, float( 0.04 ), vec2( 0.5, 0.5 ), float( 1.0 ) );
		const v = length( screenUV.sub( 0.5 ).mul( vec2( 1.0, 0.85 ) ) );
		out = vec4( out.rgb.mul( smoothstep( 0.95, 0.35, v ).mul( 0.22 ).add( 0.78 ) ), 1 );
		this.setGrain( settings.grain );
		out = film( out, this.grainAmount );

		this.pipeline.outputNode = out;
		this.pipeline.needsUpdate = true;
		this.graph = out;
		if ( old ) this.free( old, oldPasses );

	}

	/** Project the sun into screen UV each frame (for the shafts) and fade when off-screen/behind. */
	update( dt: number, angularSpeed: number ) {

		const cam = this.camera;
		const p = cam.position.clone().addScaledVector( sunDirection, 1000 ).project( cam );
		const behind = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( cam.quaternion ).dot( sunDirection ) < 0;
		this.sunUV.value.set( p.x * 0.5 + 0.5, 1 - ( p.y * 0.5 + 0.5 ) );
		const off = Math.max( Math.abs( p.x ), Math.abs( p.y ) );
		this.sunVisible.value = behind ? 0 : THREE.MathUtils.clamp( 1.6 - off, 0, 1 );
		// camera motion blur only on genuinely fast turns, and subtle (strong blur reads as edges smearing)
		const target = settings.motionBlur ? THREE.MathUtils.clamp( ( angularSpeed - 2.0 ) * 0.15, 0, 0.35 ) : 0;
		this.blurAmount.value = THREE.MathUtils.damp( this.blurAmount.value, target, 12, dt );

	}

	render() { this.pipeline.render(); }

}

export { clamp, Fn };
