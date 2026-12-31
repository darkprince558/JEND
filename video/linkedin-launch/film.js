    const tl = gsap.timeline({ paused: true })
    const $ = (s) => document.querySelector(s)

    // ---------- camera over the lake. One zoom for every layer, parallax on x only,
    // so the waterline never opens a gap.
    const depth = { sky: 0.25, sun: 0.35, cloud: 0.5, ridge: 0.7, lake: 0.92, shore: 0.92, front: 1 }
    const layers = Object.entries(depth).map(([k, d]) => ['#L' + k, d]).concat([['#stage', 1]])
    const camera = (x, y, z, d) => ({ x: 960 - z * (1380 + (x - 1380) * d), y: 540 - z * y, scale: z })
    const cam = (x, y, z, t, dur, ease = 'power2.inOut') => layers.forEach(([el, d]) =>
      dur ? tl.to(el, { ...camera(x, y, z, d), duration: dur, ease }, t) : tl.set(el, camera(x, y, z, d), t))
    // ---------- UI view: put app pixel (fx, fy) at screen (cx, cy) at scale s
    const at = {}
    const view = (id, cx, cy, fx, fy, s, t, dur = 0, ease = 'power3.inOut') => {
      at[id] = [cx, cy, fx, fy, s]
      const v = { x: cx - fx * s, y: cy - fy * s, scale: s }
      dur ? tl.to(id, { ...v, duration: dur, ease }, t) : tl.set(id, v, t)
    }
    const spot = (id, x, y) => { const [cx, cy, fx, fy, s] = at[id]; return [cx + (x - fx) * s, cy + (y - fy) * s] }
    const hide = (s, t = 0) => tl.set(s, { autoAlpha: 0 }, t)
    const show = (s, t) => tl.set(s, { autoAlpha: 1 }, t)
    const swap = (a, b, t, pop = true) => {
      hide(a, t); show(b, t)
      if (pop) tl.fromTo(b, { scale: 0.955 }, { scale: 1, duration: 0.34, ease: 'back.out(1.7)', immediateRender: false }, t)
    }
    const blurOut = (s, t, d, b = 14) => tl.fromTo(s, { filter: 'blur(0px)' }, { filter: `blur(${b}px)`, duration: d, ease: 'power2.in', immediateRender: false }, t)
    const blurIn = (s, t, d, b = 14) => tl.fromTo(s, { filter: `blur(${b}px)` }, { filter: 'blur(0px)', duration: d, ease: 'power2.out', immediateRender: false }, t)
    const whip = (t, d) => { blurOut('#world', t, d * 0.45, 9); blurIn('#world', t + d * 0.45, d * 0.55, 9) }
    // big pixel type is stamped, never faded
    const stamp = (s, t) => tl.fromTo(s, { autoAlpha: 0, scale: 1.35, transformOrigin: '30% 60%' }, { autoAlpha: 1, scale: 1, duration: 0.2, ease: 'power4.out', immediateRender: false }, t)
    const cursor = (x, y, t, d, ease = 'power3.inOut') => tl.to('#cur', { x, y, duration: d, ease }, t)
    const click = (t) => { tl.to('#cur', { scale: 0.78, duration: 0.06, transformOrigin: '0 0' }, t - 0.06); tl.to('#cur', { scale: 1, duration: 0.18, ease: 'back.out(3)' }, t) }
    const splash = (x, t) => ['#spA', '#spB', '#spC', '#spD'].forEach((s, i) => {
      tl.set(s, { x: x - 1380, autoAlpha: 1 }, t + i * 0.09); hide(s, t + (i + 1) * 0.09)
    })
    const fly = (el, pts, t, dur, ease) => { // sampled quadratic path, nose follows the tangent
      const [[ax, ay], [bx, by], [cx, cy]] = pts, n = 14, e = gsap.parseEase(ease), kf = []
      for (let i = 0; i <= n; i++) {
        const u = e(i / n), v = 1 - u
        const dx = 2 * v * (bx - ax) + 2 * u * (cx - bx), dy = 2 * v * (by - ay) + 2 * u * (cy - by)
        kf.push({ x: v * v * ax + 2 * u * v * bx + u * u * cx, y: v * v * ay + 2 * u * v * by + u * u * cy, rotation: (Math.atan2(dy, dx) * 180) / Math.PI - 20 })
      }
      tl.set(el, { ...kf[0], autoAlpha: 1 }, t)
      kf.slice(1).forEach((k, i) => tl.to(el, { ...k, duration: dur / n, ease: 'none' }, t + (i * dur) / n))
    }
    const night = (on, t, d) => {
      tl.to('.nt', { opacity: on, duration: d, ease: 'power1.inOut' }, t)
    }

    // ---------- opening state
    gsap.set('.nt', { opacity: 0 })
    gsap.set(['.st', '#spA', '#spB', '#spC', '#spD', '#laptop_happy', '#dart', '#cur', '#fly', '.mini', '#pmail', '#pcable', '#pform', '#file_sad', '#b_there', '#no1', '#no2', '#b_wifi', '#flash', '#tap', '.word small', '.word strong', '.badge', '#url'], { autoAlpha: 0 })

    // ---------- 1. here / there
    cam(800, 880, 1.55, 0)
    cam(800, 892, 1.62, 0, 1.55, 'sine.out')
    tl.fromTo('#hero', { y: -620 }, { y: 0, duration: 0.34, ease: 'power2.in' }, 0)
    tl.fromTo('#hero', { scaleY: 0.72, scaleX: 1.2, transformOrigin: '50% 100%' }, { scaleY: 1, scaleX: 1, duration: 0.5, ease: 'elastic.out(1, .45)', immediateRender: false }, 0.34)
    show('#w_here small', 0.4); stamp('#w_here strong', 0.95)
    cam(1990, 880, 1.55, 1.6, 0.62, 'power3.inOut'); whip(1.6, 0.62)
    tl.to('#w_here', { x: -1900, duration: 0.62, ease: 'power3.inOut' }, 1.6)
    show('#w_there small', 2.08); stamp('#w_there strong', 2.5)
    tl.to('#w_there', { y: -760, duration: 0.26, ease: 'power3.in' }, 3.04)
    // ---------- 2. three ways to sink
    cam(1385, 640, 0.9, 3.05, 0.6)
    const sink = (s, x, t, r) => {
      tl.to(s, { y: '+=760', rotation: r, duration: 0.62, ease: 'power2.in' }, t)
      splash(x, t + 0.26); hide(s, t + 0.64)
    }
    show('#pmail', 3.7)
    tl.fromTo('#pmail', { x: -560, y: 260, scale: 0.3 }, { x: 0, y: 0, scale: 1, duration: 0.6, ease: 'power3.out', immediateRender: false }, 3.7)
    hide('#pmail .tag'); show('#pmail .tag', 4.3)
    tl.fromTo('#pmail .tag', { scale: 1.5 }, { scale: 1, duration: 0.2, ease: 'power4.out', immediateRender: false }, 4.3)
    tl.to('#pmail', { rotation: 7, duration: 0.12, yoyo: true, repeat: 3, ease: 'sine.inOut' }, 4.5)
    sink('#pmail', 1328, 4.98, 24)
    hide('#file', 5.0); show('#file_sad', 5.0)
    show('#pcable', 5.45)
    tl.fromTo('#pcable', { x: -1100 }, { x: 0, duration: 0.5, ease: 'expo.out', immediateRender: false }, 5.45)
    tl.to('#pcable', { x: 14, duration: 0.05, yoyo: true, repeat: 5, ease: 'none' }, 6.0)
    sink('#pcable', 1540, 6.32, 5)
    show('#pform', 6.85)
    tl.fromTo('#pform', { y: -900 }, { y: 0, duration: 0.48, ease: 'back.out(1.2)', immediateRender: false }, 6.85)
    hide('#pform em'); show('#pform em', 7.34)
    tl.to('#pform', { x: 12, duration: 0.05, yoyo: true, repeat: 5, ease: 'none' }, 7.34)
    sink('#pform', 1330, 8.35, -9)
    // ---------- 3. Jend
    fly('#dart', [[-260, -160], [120, 260], [330, 850]], 8.72, 0.42, 'power1.in')
    const lift = 9.12
    hide('#file_sad', lift); show('#file', lift)
    fly('#dart', [[330, 850], [900, 900], [2250, 60]], lift, 0.5, 'power2.in')
    tl.to('#hero', { keyframes: { x: [0, 420, 2300], y: [0, -40, -1100], rotation: [0, 14, 60], easeEach: 'none' }, duration: 0.5, ease: 'power2.in' }, lift)
    cam(1440, 640, 1, lift, 0.5, 'power2.in')
    fly('#dart', [[-300, 900], [500, 980], [1272, 508]], 9.62, 0.2, 'power1.out')
    tl.set('#dart', { scale: 0.88, rotation: 0 }, 9.82); hide('#dart', 9.86)
    show('#badge1', 9.8)
    tl.fromTo('#badge1', { scale: 1.12, x: -66, y: -26 }, { scale: 1, x: 0, y: 0, duration: 0.45, ease: 'expo.out', immediateRender: false }, 9.8)
    cam(1440, 652, 1.07, 9.8, 0.1, 'power4.out'); cam(1440, 640, 1, 9.9, 0.5, 'power2.out')
    // the badge becomes the one in the app's own header
    const k = 142 * 1.5 / 1100
    tl.to('#badge1', { x: 51.5 * 1.5 - 410, y: 26.5 * 1.5 - 300, scale: k, duration: 0.5, ease: 'power3.inOut' }, 10.75)
    hide('#badge1', 11.25)
    // ---------- 4. drop it, get a code
    view('#v_app', 960, 540, 640, 360, 1.5, 0)
    tl.set('#hero', { x: 0, y: 0, rotation: 0 }, 10.4); hide('#hero', 10.4)
    show('#nav_day', 11.2)
    tl.fromTo('#nav_day', { clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0% 0 0)', duration: 0.3, ease: 'power2.out', immediateRender: false }, 11.2)
    show('#send0', 10.95)
    tl.fromTo('#send0', { y: 640 }, { y: 0, duration: 0.55, ease: 'expo.out', immediateRender: false }, 10.95)
    tl.set('#hero', { x: 0, y: 0 }, 11.2)
    show('#cur', 11.3)
    tl.set('#cur', { x: 260, y: 1120 }, 11.3)
    cursor(930, 520, 11.32, 0.72, 'power2.inOut')
    swap('#send0', '#send_drag', 11.7, false)
    const carried = $('#file').cloneNode(); carried.id = 'carried'; $('#air').insertBefore(carried, $('#cur'))
    carried.style.cssText += ';position:absolute;left:0;top:0;width:136px;height:168px'
    gsap.set('#carried', { autoAlpha: 0 })
    show('#carried', 11.3)
    tl.set('#carried', { x: 200, y: 1090, rotation: -8 }, 11.3)
    tl.to('#carried', { x: 870, y: 490, duration: 0.72, ease: 'power2.inOut' }, 11.35)
    tl.to('#carried', { scale: 0.2, y: 560, rotation: 0, duration: 0.14, ease: 'power3.in' }, 12.1); hide('#carried', 12.24)
    click(12.1)
    swap('#send_drag', '#send_file', 12.24)
    view('#v_app', 960, 560, 640, 430, 2.0, 12.3, 0.5)
    cursor(...spot('#v_app', 660, 536), 12.4, 0.5)
    click(13.0)
    swap('#send_file', '#send_code', 13.04)
    view('#v_app', 960, 500, 672, 292, 3.5, 13.1, 0.55)
    cursor(1980, 1180, 13.1, 0.5, 'power2.in'); hide('#cur', 13.7)
    // ---------- 5. type it on the console
    tl.to('#v_app', { x: '-=2600', duration: 0.42, ease: 'power3.in' }, 14.32); blurOut('#v_app', 14.42, 0.3, 12)
    cam(1795, 640, 1, 14.32, 0.8, 'power3.inOut'); whip(14.32, 0.8)
    show('#con0', 14.3)
    view('#v_con', 2900, 560, 640, 360, 1.5, 0)
    view('#v_con', 960, 520, 610, 436, 2.35, 14.55, 0.55, 'expo.out')
    for (let i = 1; i <= 16; i++) { const id = '#type' + String(i).padStart(2, '0'), t = 15.12 + i * 0.075; show(id, t); if (i > 1) hide('#type' + String(i - 1).padStart(2, '0'), t) }
    swap('#con0', '#con_join', 16.55, false); hide('#type16', 16.55)
    view('#v_con', 960, 540, 634, 360, 1.5, 16.45, 0.5)
    show('#cur', 16.4); tl.set('#cur', { x: 1980, y: 900 }, 16.4)
    cursor(...spot('#v_con', 650, 270), 16.42, 0.45)
    click(16.92)
    for (let i = 0; i < 14; i++) { const id = '#p' + String(i).padStart(2, '0'), t = 16.96 + i * 0.075; show(id, t); if (i) hide('#p' + String(i - 1).padStart(2, '0'), t) }
    hide('#p13', 18.02); swap('#con_join', '#con_ready', 18.02, false)
    view('#v_con', 1330, 540, 634, 360, 1.22, 17.86, 0.4, 'power3.out')
    cursor(...spot('#v_con', 660, 280), 17.9, 0.45)
    hide('#laptop', 18.02); show('#laptop_happy', 18.02); hide('#laptop_happy', 22.1)
    stamp('#b_there', 18.12)
    click(18.8)
    tl.to('#v_con', { y: '+=1250', rotation: 5, duration: 0.42, ease: 'power3.in' }, 19.12)
    tl.to('#b_there', { x: -900, duration: 0.3, ease: 'power3.in' }, 19.12)
    cursor(1500, 1250, 19.1, 0.35, 'power2.in'); hide('#cur', 19.5)
    // ---------- 6. no account, nothing to install. The sun goes down on it.
    cam(1385, 640, 0.9, 19.1, 0.8)
    stamp('#no1', 19.62); stamp('#no2', 20.52)
    night(1, 20.7, 1.5)
    tl.to('#s_no', { x: -2100, duration: 0.4, ease: 'power3.in' }, 21.75)
    // ---------- 7. phone to laptop
    cam(930, 640, 1.05, 21.75, 0.9, 'power3.inOut'); whip(21.75, 0.8)
    gsap.set('#v_ph', { scale: 450 / 390, y: -2 })
    show('#gal', 21.9)
    tl.fromTo('#phone', { y: 1150, rotation: 10 }, { y: 0, rotation: 0, duration: 0.7, ease: 'expo.out' }, 22.0)
    tl.to('#gal', { x: 70, duration: 1.8, ease: 'power1.inOut' }, 22.1)
    view('#v_lap', 2700, 540, 640, 417, 1.6, 0); show('#lap_qr', 22.6)
    view('#v_lap', 1280, 500, 640, 417, 1.6, 22.95, 0.6, 'expo.out')
    tl.to('#phone', { x: 330, rotation: 7, duration: 0.42, ease: 'power3.inOut' }, 23.75)
    tl.fromTo('#flash', { autoAlpha: 0.95 }, { autoAlpha: 0, duration: 0.3, ease: 'power2.out', immediateRender: false }, 24.22)
    hide('#gal', 24.22); show('#ph0', 24.22); swap('#lap_qr', '#lap_conn', 24.3)
    tl.to('#phone', { x: 0, rotation: 0, duration: 0.42, ease: 'power3.inOut' }, 24.36)
    swap('#ph0', '#ph1', 24.72, false)
    tl.fromTo('#tap', { autoAlpha: 0, scale: 1.9 }, { autoAlpha: 0.85, scale: 1, duration: 0.2, ease: 'power3.out' }, 24.98)
    tl.to('#tap', { scale: 0.8, duration: 0.06 }, 25.18); tl.to('#tap', { autoAlpha: 0, scale: 1.3, duration: 0.2 }, 25.26)
    show('#cur', 25.9); tl.set('#cur', { x: 1980, y: 1000 }, 25.9)
    swap('#ph1', '#ph2', 25.26, false)
    show('#fly', 25.26)
    tl.set('#fly', { x: 209, y: 333, scale: 1, rotation: 0, transformOrigin: '50% 50%' }, 25.26)
    tl.to('#fly', { keyframes: { x: [209, 560, 960], y: [333, 60, 372], rotation: [0, -12, 0], scale: [1, 1.15, 1.5], easeEach: 'none' }, duration: 0.62, ease: 'power2.inOut' }, 25.28)
    view('#v_lap', 1275, 520, 640, 414, 1.2, 25.5, 0.36, 'power2.out')
    hide('#lap_conn', 25.86)
    show('#lap_photo', 25.86); hide('#fly', 25.93)
    tl.fromTo('#lap_photo', { scale: 0.96 }, { scale: 1, duration: 0.4, ease: 'back.out(1.8)', immediateRender: false }, 25.86)
    cursor(...spot('#v_lap', 975, 436), 26.0, 0.65); click(26.78)
    swap('#lap_photo', '#lap_copied', 26.8, false)
    tl.to('#phone', { x: -760, duration: 0.42, ease: 'power3.in' }, 27.78)
    tl.to('#v_lap', { x: '-=2100', duration: 0.46, ease: 'power3.in' }, 27.82)
    cursor(-200, 700, 27.82, 0.42, 'power3.in'); hide('#cur', 28.3)
    // ---------- 8. strict Wi-Fi
    cam(1500, 640, 1.05, 27.8, 0.8, 'power3.inOut'); whip(27.8, 0.7)
    tl.fromTo('#wallT', { y: -700 }, { y: 0, duration: 0.3, ease: 'power3.in' }, 28.12)
    tl.fromTo('#wallB', { y: 700 }, { y: 0, duration: 0.3, ease: 'power3.in' }, 28.12)
    stamp('#b_wifi', 28.95)
    fly('#dart', [[-260, 300], [500, 420], [1010, 520]], 28.5, 0.36, 'power1.in')
    tl.to('#dart', { x: 760, y: 1330, rotation: -190, duration: 0.7, ease: 'power2.in' }, 28.88); hide('#dart', 29.6)
    tl.to(['#wallT', '#wallB'], { x: 16, duration: 0.05, yoyo: true, repeat: 3, ease: 'none' }, 28.87)
    view('#v_https', 580, 1700, 640, 372, 1.62, 0); show('#https0', 29.4)
    view('#v_https', 580, 500, 640, 372, 1.62, 29.5, 0.6, 'expo.out')
    show('#cur', 29.9); tl.set('#cur', { x: -80, y: 1000 }, 29.9)
    cursor(...spot('#v_https', 668, 440), 29.92, 0.6); click(30.66)
    swap('#https0', '#https1', 30.7)
    view('#v_https', 580, 510, 640, 372, 1.62, 30.72, 0.3)
    cursor(-120, 1120, 31.0, 0.5, 'power2.in'); hide('#cur', 31.5)
    view('#v_https', 580, 560, 640, 462, 2.35, 31.25, 0.55)
    tl.to('#v_https', { x: '-=1900', duration: 0.36, ease: 'power3.in' }, 32.3)
    hide('#b_wifi', 32.36)
    tl.to('#wallT', { y: -330, duration: 0.3, ease: 'back.out(1.6)' }, 32.34)
    tl.to('#wallB', { y: 250, duration: 0.3, ease: 'back.out(1.6)' }, 32.34)
    fly('#dart', [[-260, 620], [700, 600], [2300, 470]], 32.4, 0.56, 'power1.in'); hide('#dart', 32.97)
    // the lens follows the dart through the gap
    tl.to('#s_wall', { scale: 4.4, transformOrigin: '1560px 520px', duration: 0.5, ease: 'power3.in' }, 32.72)
    cam(1950, 640, 1.2, 32.6, 0.75, 'power2.inOut')
    // ---------- 9. terminal to terminal
    show('#ta0', 32.8); show('#tb0', 32.8)
    tl.fromTo('#t1', { x: -1050 }, { x: 0, duration: 0.6, ease: 'expo.out' }, 33.12)
    tl.fromTo('#t2', { x: 1080 }, { x: 0, duration: 0.6, ease: 'expo.out' }, 33.22)
    for (let i = 1; i <= 10; i++) { const id = '#bp' + String(i).padStart(2, '0'), t = 34.15 + (i - 1) * 0.085; show(id, t); hide(i > 1 ? '#bp' + String(i - 1).padStart(2, '0') : '#tb0', t) }
    swap('#bp10', '#tb9', 35.02, false); swap('#ta0', '#ta9', 35.02, false)
    tl.to('#t1', { y: -1000, duration: 0.4, ease: 'power3.in' }, 35.98)
    tl.to('#t2', { y: 1000, duration: 0.4, ease: 'power3.in' }, 36.02)
    // ---------- 10. tunnel
    cam(1385, 640, 1, 36.0, 0.8)
    view('#v_tun', 960, 1900, 640, 495, 1.72, 0); show('#tun0', 36.1)
    view('#v_tun', 960, 500, 640, 495, 1.72, 36.25, 0.6, 'expo.out')
    show('#cur', 37.0); tl.set('#cur', { x: 1980, y: 960 }, 37.0)
    cursor(...spot('#v_tun', 672, 472), 37.02, 0.62); click(37.78)
    swap('#tun0', '#tun_g0', 37.82)
    view('#v_tun', 960, 512, 640, 495, 1.24, 37.82, 0.4, 'power3.out')
    cursor(1980, 1130, 37.9, 0.4, 'power2.in'); hide('#cur', 38.35)
    swap('#tun_g0', '#tun_g1', 38.2, false); swap('#tun_g1', '#tun_g2', 38.5, false)
    fly('#m1', [[-200, 260], [200, 380], [640, 700]], 38.72, 0.4, 'power2.in'); hide('#m1', 39.12)
    swap('#tun_g2', '#tun_a', 39.12, false)
    view('#v_tun', 960, 520, 640, 640, 1.82, 39.2, 0.7, 'power2.inOut')
    swap('#tun_a', '#tun_b', 39.5, false)
    fly('#m2', [[2100, 120], [1500, 300], [700, 860]], 39.55, 0.4, 'power2.in'); hide('#m2', 39.95)
    swap('#tun_b', '#tun_c', 39.95, false); swap('#tun_c', '#tun_d', 40.3, false); swap('#tun_d', '#tun_e', 40.75, false)
    swap('#tun_e', '#tun_f', 41.4, false)
    tl.to('#v_tun', { y: '-=1300', duration: 0.46, ease: 'power3.in' }, 41.84)
    // ---------- 11. same two shores, one move
    night(0, 41.7, 1.1)
    show('#hero', 41.8); show('#laptop', 42); cam(800, 892, 1.55, 41.9, 0.8, 'power3.inOut')
    show('#w_here2 small', 42.62); stamp('#w_here2 strong', 43.62)
    cam(1990, 892, 1.55, 44.12, 0.55, 'power3.inOut'); whip(44.12, 0.55)
    tl.to('#w_here2', { x: -1900, duration: 0.55, ease: 'power3.inOut' }, 44.12)
    show('#w_there2 small', 44.5); stamp('#w_there2 strong', 44.82)
    tl.to('#w_there2', { y: -760, duration: 0.24, ease: 'power3.in' }, 45.34)
    cam(1385, 640, 0.9, 45.32, 0.42, 'power3.inOut')
    fly('#dart', [[-260, -100], [60, 400], [300, 930]], 45.5, 0.28, 'power1.in')
    fly('#dart', [[300, 930], [960, 180], [1600, 900]], 45.78, 0.5, 'power1.inOut')
    tl.to('#hero', { keyframes: { x: [0, 370, 740, 1110, 1430], y: [0, -340, -450, -350, -20], rotation: [0, -10, 0, 10, 0], easeEach: 'none' }, duration: 0.5, ease: 'power1.inOut' }, 45.78)
    tl.to('#hero', { scale: 0.45, duration: 0.14, ease: 'power3.in' }, 46.18)
    hide('#hero', 46.3); hide('#dart', 46.3)
    hide('#laptop', 46.28); show('#laptop_happy', 46.28)
    tl.fromTo('#laptop_happy', { scaleY: 0.7, scaleX: 1.16, transformOrigin: '50% 100%' }, { scaleY: 1, scaleX: 1, duration: 0.6, ease: 'elastic.out(1, .42)', immediateRender: false }, 46.28)
    cam(1560, 700, 1.12, 46.28, 0.6, 'power3.out')
    // ---------- 12. sign-off
    fly('#dart', [[-260, 1000], [500, 900], [1244, 418]], 46.78, 0.3, 'power1.out'); hide('#dart', 47.1)
    show('#badge2', 47.06)
    tl.fromTo('#badge2', { scale: 1.12, x: -60, y: -24 }, { scale: 1, x: 0, y: 0, duration: 0.45, ease: 'expo.out', immediateRender: false }, 47.06)
    stamp('#url', 48.12)
    cam(1385, 640, 0.9, 46.88, 0.6, 'power2.inOut')
    cam(1385, 625, 0.93, 47.5, 4.5, 'sine.out')

    window.__timelines = window.__timelines || {}
    window.__timelines['main'] = tl
