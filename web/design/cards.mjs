// Public, static text only. The preview must never depend on an invite or its contents.
export const cards = {
  home: {
    path: '/',
    heading: ['Send it', 'with JEND'],
    title: 'JEND · Share across devices',
    description:
      'Move files, photos, links and text between devices. Open JEND in a browser to get started.',
    colors: ['#f4edff', '#ccb4ff', '#5526a2'],
  },
  receive: {
    path: '/receive',
    heading: ['Receive a', 'transfer'],
    title: 'Receive a transfer on JEND',
    description: 'Open the link to connect to the sender and review what they’re sharing.',
    colors: ['#edf6ff', '#a8cfff', '#1551b5'],
  },
  connect: {
    path: '/connect',
    heading: ['Join a', 'chat'],
    title: 'Join a JEND chat',
    description:
      'Request access to the conversation. The host approves you before you can exchange messages and files.',
    colors: ['#e3fcf3', '#86e4c6', '#006953'],
  },
  tunnel: {
    path: '/tunnel',
    heading: ['Join a', 'Tunnel'],
    title: 'Join a JEND Tunnel',
    description:
      'Share files and messages across networks in a room for up to eight people. The host approves each guest.',
    colors: ['#eeeaff', '#c5b5ff', '#4924ae'],
  },
  phone: {
    path: '/phone',
    heading: ['Pair your', 'phone'],
    title: 'Pair your phone with JEND',
    description:
      'Take a photo, scan a document or send files and text straight to the other device.',
    colors: ['#fff3e7', '#ffbe9f', '#ac3b23'],
  },
  nearby: {
    path: '/nearby',
    heading: ['Find nearby', 'devices'],
    title: 'Find nearby devices with JEND',
    description: 'Discover computers running the JEND CLI on your local network.',
    colors: ['#e6faff', '#94dcea', '#03627e'],
  },
  install: {
    path: '/install',
    heading: ['Get the', 'JEND CLI'],
    title: 'Install the JEND CLI',
    description:
      'Send and receive from your terminal. Get the commands for macOS, Windows and Linux.',
    colors: ['#f0f2fc', '#c1c9f3', '#344991'],
  },
  console: {
    path: '/console',
    heading: ['Retro', 'console'],
    title: 'Open the JEND retro console',
    description: 'Share files and chat inside a pocket-sized retro console, right in your browser.',
    colors: ['#f9edff', '#e6bfff', '#752ca3'],
  },
  'qr-help': {
    path: '/qr-help',
    heading: ['Quick start', 'guide'],
    title: 'Get started with JEND',
    description: 'Learn how to pair devices and send your first transfer with a QR code or link.',
    colors: ['#fff9da', '#ffda85', '#924905'],
  },
  upload: {
    path: '/u/:token',
    heading: ['Send to a', 'computer'],
    title: 'Send files to a computer with JEND',
    description: 'Choose files to send to the computer that shared this local upload link.',
    colors: ['#fff1f7', '#ffbed9', '#a12564'],
  },
  download: {
    path: '/d/:token',
    heading: ['Download', 'a file'],
    title: 'Download a file with JEND',
    description: 'Open the local transfer to review the file shared by the other computer.',
    colors: ['#e6f8ff', '#82d6fc', '#005a96'],
  },
  legacy: {
    path: '/c/:token',
    heading: ['Legacy', 'chat'],
    title: 'JEND · Legacy CLI chat',
    description:
      'This older chat link can expose your IP address to the other person. Only continue with someone you trust.',
    colors: ['#f1f9e5', '#c9e68a', '#476214'],
  },
}
