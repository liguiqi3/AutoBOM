import type { CollectionConfig } from 'payload'

import { L, N } from '@/lib/payload/labels'

export const Media: CollectionConfig = {
  slug: 'media',
  labels: N('媒体文件', 'Media file', 'Media Files'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['filename', 'mimeType', 'filesize', 'createdAt'],
    listSearchableFields: ['alt'],
    group: L('系统', 'System'),
  },
  access: {
    read: () => true,
  },
  fields: [
    {
      name: 'alt',
      label: L('替代文字', 'Alt text'),
      type: 'text',
      required: true,
    },
  ],
  upload: true,
}
