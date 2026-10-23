import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', 'DELIVERFLOW_')
  return {
  plugins: [react()],
  server:{
    proxy: {
      '/api': env.DELIVERFLOW_API_TARGET || 'http://127.0.0.1:3001',
      '/pod': env.DELIVERFLOW_API_TARGET || 'http://127.0.0.1:3001',
    },
  },
  }
})
