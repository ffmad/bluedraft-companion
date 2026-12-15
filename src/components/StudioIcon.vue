<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    style="flex-shrink: 0; display: inline-block; vertical-align: middle;"
  >
    <template v-if="name === 'cube'">
      <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
      <path d="m3.3 7 8.7 5 8.7-5" />
      <path d="M12 22V12" />
    </template>
    <template v-else-if="name === 'photo-match'">
      <path d="M8 3H4a1 1 0 0 0-1 1v4m13-5h4a1 1 0 0 1 1 1v4M3 16v4a1 1 0 0 0 1 1h4m13-5v4a1 1 0 0 1-1 1h-4"/>
      <path d="m6.5 9 5.5-3 5.5 3v6L12 18l-5.5-3ZM6.5 9l5.5 3 5.5-3M12 12v6"/>
    </template>
    <template v-else-if="name === 'brush'"><path d="M9 14a10 10 0 0 1 1-2l9-10a2 2 0 0 1 3 3L12 15M11 16c0 5-5 6-9 5 3-2 1-7 6-7a3 3 0 0 1 3 2Z"/></template>
    <template v-else-if="name === 'undo'"><path d="M3 11h12a5 5 0 0 1 0 10h-4M9 5l-6 6 6 6"/></template>
    <template v-else-if="name === 'redo'"><path d="M21 11H9a5 5 0 0 0 0 10h4M15 5l6 6-6 6"/></template>
    <template v-else-if="name === 'route'"><circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M9 5h7a3.5 3.5 0 0 1 0 7H8a3.5 3.5 0 0 0 0 7h7"/></template>
    <template v-else-if="name === 'forest'"><path d="M9 17H2l4-6H4l5-8 5 8h-2l4 6H9v4m7-14 2-3 4 7h-2l3 6h-4v4"/></template>
    <template v-else-if="name === 'structure'"><path d="M3 21V7l9-5 9 5v14h-6V11H9v10H3ZM3 7h18"/></template>
    <template v-else-if="name === 'cloud'"><path d="M6 19a4 4 0 0 1-.6-8 6 6 0 0 1 11-1 4.5 4.5 0 0 1 1 9Z"/><path d="M12 5a5 5 0 0 1 9 4"/></template>
    <template v-else-if="name === 'wheel'"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="2.1"/><path d="m3 10 7 2m4 0 7-2m-9 4v7"/></template>
    <template v-else-if="name === 'walk'"><circle cx="14" cy="4" r="2"/><path d="m6 13 2-4 5-2 2 4 4 2m-6-6-2 7 4 3 1 5m-6-8-1 5-4 3"/></template>
    <template v-else-if="name === 'help'"><circle cx="12" cy="12" r="9.5"/><path d="M9 9a3 3 0 1 1 4 2.8c-.9.4-1 1-1 2M12 17h.01"/></template>
    <template v-else-if="name === 'doors'"><path d="M3 21V4h18v17M7 21V8h10v13M12 8v13"/></template>
    <template v-else-if="name === 'landscape'"><path d="m2 19 7-13 4 7 3-5 6 11Z M6 12l2 1 2-2 2 1"/><circle cx="17" cy="4" r="1.8"/></template>
    <template v-else-if="name === 'orbit'"><path d="M18 6c2.7.8 4 2 4 3.6C22 12.6 17.5 15 12 15S2 12.6 2 9.6C2 7.9 3.6 6.6 6.3 6m-2.5-3L7 6l-3.2 3"/><ellipse cx="12" cy="12" rx="4.4" ry="9.7" transform="rotate(25 12 12)"/></template>
    <template v-else-if="name === 'touch'"><path d="M6 8a5 5 0 1 1 9 0M9 14V6a1.6 1.6 0 0 1 3 0v5h2l5 2v5l-2 4h-7l-6-7a1.6 1.6 0 0 1 2.5-2L9 15Z"/></template>
    <template v-else-if="name === 'sort'"><path d="M3 5h12M3 10h9M3 15h6m9-8v13l-4-4m4 4 4-4"/></template>
    <template v-else-if="name === 'graph'"><circle cx="6" cy="7" r="3"/><circle cx="18" cy="6" r="2.5"/><circle cx="13" cy="18" r="3"/><path d="M9 7l6-.6M7.5 10l4 5.5M17 9l-3 6"/></template>
    <template v-else-if="name === 'joint'">
      <path d="m5.5 12.5 7-7M11.5 18.5l7-7"/>
      <circle cx="6.5" cy="17.5" r="4"/><circle cx="17.5" cy="6.5" r="4"/>
      <circle cx="6.5" cy="17.5" r="1"/><circle cx="17.5" cy="6.5" r="1"/>
    </template>
    <template v-else-if="name === 'layers'">
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 12 12 17 22 12" />
      <polyline points="2 17 12 22 22 17" />
    </template>
    <template v-else-if="name === 'folder'">
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </template>
    <template v-else-if="name === 'eye'">
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </template>
    <template v-else-if="name === 'eye-off'">
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" x2="22" y1="2" y2="22" />
    </template>
    <template v-else-if="name === 'focus'">
      <circle cx="12" cy="12" r="3" />
      <path d="M3 7V5a2 2 0 0 1 2-2h2" />
      <path d="M17 3h2a2 2 0 0 1 2 2v2" />
      <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    </template>
    <template v-else-if="name === 'play'">
      <polygon points="6 3 20 12 6 21 6 3" />
    </template>
    <template v-else-if="name === 'pause'">
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </template>
    <template v-else-if="name === 'square'">
      <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'scissors'">
      <circle cx="6" cy="6" r="3" />
      <path d="M8.12 8.12 12 12" />
      <path d="M20 4 8.12 15.88" />
      <circle cx="6" cy="18" r="3" />
      <path d="M14.8 14.8 20 20" />
    </template>
    <template v-else-if="name === 'explode'">
      <path d="m15 15 6 6" />
      <path d="m15 9 6-6" />
      <path d="M21 16v5h-5" />
      <path d="M21 8V3h-5" />
      <path d="M3 16v5h5" />
      <path d="m3 21 6-6" />
      <path d="M3 8V3h5" />
      <path d="M9 9 3 3" />
    </template>
    <template v-else-if="name === 'sliders'">
      <line x1="21" x2="14" y1="4" y2="4" />
      <line x1="10" x2="3" y1="4" y2="4" />
      <line x1="21" x2="12" y1="12" y2="12" />
      <line x1="8" x2="3" y1="12" y2="12" />
      <line x1="21" x2="16" y1="20" y2="20" />
      <line x1="12" x2="3" y1="20" y2="20" />
      <circle cx="12" cy="4" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="14" cy="20" r="2" />
    </template>
    <template v-else-if="name === 'sparkles'">
      <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
    </template>
    <template v-else-if="name === 'pin'">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </template>
    <template v-else-if="name === 'check'">
      <path d="M20 6 9 17l-5-5" />
    </template>
    <template v-else-if="name === 'check-circle'">
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </template>
    <template v-else-if="name === 'alert'">
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </template>
    <template v-else-if="name === 'brain'">
      <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
      <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
      <path d="M12 5v13" />
    </template>
    <template v-else-if="name === 'compare'">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="12" x2="12" y1="2" y2="22" />
    </template>
    <template v-else-if="name === 'shield'">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
      <path d="m9 12 2 2 4-4" />
    </template>
    <template v-else-if="name === 'wrench'">
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" />
    </template>
    <template v-else-if="name === 'blueprint'">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 9h18" />
      <path d="M9 21V9" />
    </template>
    <template v-else-if="name === 'sun'">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
    </template>
    <template v-else-if="name === 'moon'">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </template>
    <template v-else-if="name === 'bolt'">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </template>
    <template v-else-if="name === 'plus'">
      <path d="M5 12h14" /><path d="M12 5v14" />
    </template>
    <template v-else-if="name === 'edit'">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </template>
    <template v-else-if="name === 'camera'">
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" />
      <circle cx="12" cy="13" r="3" />
    </template>
    <template v-else-if="name === 'image'">
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </template>
    <template v-else-if="name === 'palette'">
      <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
      <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
      <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
      <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
      <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2Z" />
    </template>
    <template v-else-if="name === 'compass'">
      <circle cx="12" cy="12" r="10" />
      <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
    </template>
    <template v-else-if="name === 'grid'">
      <rect width="7" height="7" x="3" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="14" rx="1" />
      <rect width="7" height="7" x="3" y="14" rx="1" />
    </template>
    <template v-else-if="name === 'chevron-down'">
      <path d="m6 9 6 6 6-6" />
    </template>
    <template v-else-if="name === 'chevron-right'">
      <path d="m9 18 6-6-6-6" />
    </template>
    <template v-else-if="name === 'arrow-up'">
      <path d="m18 15-6-6-6 6" />
    </template>
    <template v-else-if="name === 'update'">
      <circle cx="12" cy="12" r="9.5" />
      <path d="m8.5 11.5 3.5-3.5 3.5 3.5" />
      <path d="M12 8v8" />
    </template>
    <template v-else-if="name === 'arrow-down'">
      <path d="m6 9 6 6 6-6" />
    </template>
    <template v-else-if="name === 'x'">
      <path d="M18 6 6 18" /><path d="m6 6 12 12" />
    </template>
    <template v-else-if="name === 'copy'">
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </template>
    <template v-else-if="name === 'refresh'">
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </template>
    <template v-else-if="name === 'clock'">
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </template>
    <template v-else-if="name === 'film'">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M7 3v18" /><path d="M17 3v18" />
      <path d="M3 7.5h4" /><path d="M3 12h18" /><path d="M3 16.5h4" />
      <path d="M17 7.5h4" /><path d="M17 16.5h4" />
    </template>
    <template v-else-if="name === 'sidebar'">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </template>
    <template v-else-if="name === 'split'">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M12 3v18" />
    </template>
    <template v-else-if="name === 'menu'">
      <line x1="4" x2="20" y1="6" y2="6" />
      <line x1="4" x2="20" y1="12" y2="12" />
      <line x1="4" x2="20" y1="18" y2="18" />
    </template>
    <template v-else-if="name === 'hand'">
      <path d="M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2" />
      <path d="M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2" />
      <path d="M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8" />
      <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
    </template>
    <template v-else-if="name === 'volume-on'">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </template>
    <template v-else-if="name === 'volume-off'">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <line x1="22" x2="16" y1="9" y2="15" />
      <line x1="16" x2="22" y1="9" y2="15" />
    </template>
    <template v-else-if="name === 'monitor'">
      <rect width="20" height="14" x="2" y="3" rx="2" />
      <line x1="8" x2="16" y1="21" y2="21" />
      <line x1="12" x2="12" y1="17" y2="21" />
    </template>
    <template v-else-if="name === 'mic'">
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" x2="12" y1="19" y2="22" />
    </template>
    <template v-else-if="name === 'download'">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" x2="12" y1="15" y2="3" />
    </template>
    <template v-else-if="name === 'home'">
      <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <polyline points="9 22 9 12 15 12 15 22" />
    </template>
    <template v-else-if="name === 'arrow-left'">
      <path d="m12 19-7-7 7-7" />
      <path d="M19 12H5" />
    </template>
    <template v-else-if="name === 'arrow-right'">
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </template>
    <template v-else-if="name === 'search'">
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </template>
    <template v-else-if="name === 'star'">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </template>
    <template v-else-if="name === 'more'">
      <circle cx="12" cy="12" r="1.4" fill="currentColor" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" />
      <circle cx="5" cy="12" r="1.4" fill="currentColor" />
    </template>
    <template v-else-if="name === 'archive'">
      <rect width="20" height="5" x="2" y="3" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </template>
    <template v-else-if="name === 'trash'">
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </template>
    <template v-else-if="name === 'list'">
      <line x1="8" x2="21" y1="6" y2="6" />
      <line x1="8" x2="21" y1="12" y2="12" />
      <line x1="8" x2="21" y1="18" y2="18" />
      <line x1="3" x2="3.01" y1="6" y2="6" />
      <line x1="3" x2="3.01" y1="12" y2="12" />
      <line x1="3" x2="3.01" y1="18" y2="18" />
    </template>
    <template v-else-if="name === 'upload'">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" x2="12" y1="3" y2="15" />
    </template>
    <template v-else-if="name === 'link'">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </template>
    <template v-else-if="name === 'tag'">
      <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
      <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
    </template>
    <template v-else-if="name === 'activity'">
      <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
    </template>
    <template v-else-if="name === 'zoom-in'">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" x2="16.65" y1="21" y2="16.65" />
      <line x1="11" x2="11" y1="8" y2="14" />
      <line x1="8" x2="14" y1="11" y2="11" />
    </template>
    <template v-else-if="name === 'zoom-out'">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" x2="16.65" y1="21" y2="16.65" />
      <line x1="8" x2="14" y1="11" y2="11" />
    </template>
    <template v-else-if="name === 'maximize'">
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" x2="14" y1="3" y2="10" />
      <line x1="3" x2="10" y1="21" y2="14" />
    </template>
    <template v-else-if="name === 'external-link'">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" x2="21" y1="14" y2="3" />
    </template>
    <template v-else-if="name === 'chevron-left'">
      <path d="m15 18-6-6 6-6" />
    </template>
    <template v-else-if="name === 'globe'">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </template>
    <template v-else-if="name === 'lock'">
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </template>
    <template v-else-if="name === 'code'">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </template>
    <template v-else-if="name === 'share'">
      <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
      <polyline points="16 6 12 2 8 6" />
      <line x1="12" x2="12" y1="2" y2="15" />
    </template>
    <template v-else-if="name === 'cpu'">
      <rect width="16" height="16" x="4" y="4" rx="2" />
      <rect width="6" height="6" x="9" y="9" rx="1" />
      <path d="M15 2v2" /><path d="M15 20v2" /><path d="M2 15h2" /><path d="M2 9h2" />
      <path d="M20 15h2" /><path d="M20 9h2" /><path d="M9 2v2" /><path d="M9 20v2" />
    </template>
    <template v-else-if="name==='scene'"><path d="m3 6 16-4 1.2 4.4-16 4zM4 10.5h17V21H4zM7 5l3 3.5M13 3.5l3 3.5"/><path fill="currentColor" stroke="none" d="M10.6 12.8v6l5.5-3z"/></template>
    <template v-else-if="name==='undo'"><path d="M9 4 3 10l6 6M3 10h12a6 6 0 1 1 0 12h-4" transform="translate(0 -1)"/></template>
    <template v-else-if="name==='redo'"><path d="M15 4 21 10l-6 6M21 10H9a6 6 0 1 0 0 12h4" transform="translate(0 -1)"/></template>
    <template v-else-if="name==='move'"><path d="M12 2v20m-3-17 3-3 3 3M9 19l3 3 3-3M2 12h20m-17-3-3 3 3 3M19 9l3 3-3 3"/></template>
    <template v-else-if="name==='scale'"><path d="M3 12V3h18v18h-8M12 12l5-5m-4 0h4v4"/><rect x="3" y="15" width="6" height="6" rx="1"/></template>
    <template v-else-if="name==='lift'"><path d="M12 3v17M8 7l4-4 4 4M8 16l4 4 4-4M3 22h18"/></template>
    <template v-else-if="name==='spin'"><path d="M18 7c2.4 1 4 2.5 4 4 0 3-4.5 5.5-10 5.5S2 14 2 11c0-2.7 4-5 9.5-5M8 3l4 3-4 3M12 10v12"/></template>
    <template v-else-if="name==='repeat'"><path d="M2.5 10V9a3 3 0 0 1 3-3H20l-3-3m0 6 3-3M21.5 14v1a3 3 0 0 1-3 3H4l3 3m0-6-3 3"/></template>
    <template v-else-if="name==='previous'"><path d="M5 5v14M19 5 9 12l10 7z" fill="currentColor"/></template>
    <template v-else-if="name==='next'"><path d="M19 5v14M5 5l10 7-10 7z" fill="currentColor"/></template>
    <template v-else-if="name==='diamond'"><path d="m12 2 10 10-10 10L2 12Z"/></template>
    <template v-else-if="name==='aperture'"><circle cx="12" cy="12" r="10"/><path d="m9 2 5 6m6-1-5 9m4 3-10-3m-3 5-1-9m-3-3 9-1m0 0 3 1"/></template>
    <template v-else>
      <circle cx="12" cy="12" r="9" />
    </template>
  </svg>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    name: string;
    size?: number;
    strokeWidth?: number;
  }>(),
  { size: 18, strokeWidth: 1.8 }
);
</script>
