const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const SITE = 'https://e.show'
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500'
const FILTER_KW = '155477%7C190370%7C159551%7C198385%7C10053'

const $config = {
    username: 'lei111yanli198625@gmail.com',
    password: 'yu198625',
}

const headers = {
    Referer: SITE + '/',
    Origin: SITE,
    'User-Agent': UA,
}

const appConfig = {
    ver: 1,
    title: 'e.show',
    site: SITE,
    tabs: [
        {
            name: '热门电影',
            ext: { path: '/discover/movie', query: 'sort_by=popularity.desc&vote_count.gte=20' },
        },
        {
            name: '热门剧集',
            ext: { path: '/discover/tv', query: 'sort_by=popularity.desc&vote_count.gte=10' },
        },
        {
            name: '国产剧',
            ext: { path: '/discover/tv', query: 'with_origin_country=CN%7CHK%7CTW&sort_by=popularity.desc' },
        },
        {
            name: '动漫',
            ext: { path: '/discover/tv', query: 'with_genres=16&sort_by=popularity.desc' },
        },
        {
            name: '纪录片',
            ext: { path: '/discover/tv', query: 'with_genres=99&with_origin_country=CN%7CHK%7CTW&sort_by=vote_average.desc&vote_count.gte=3' },
        },
    ],
}

function parseJsonSafe(input) {
    if (typeof input === 'string') {
        try {
            return JSON.parse(input)
        } catch (e) {
            return null
        }
    }
    return input
}

// 自动登录并缓存 userToken
async function getToken(forceRefresh = false) {
    if (!forceRefresh) {
        const cached = $cache.get('eshow_user_token')
        if (cached) return cached
    }

    try {
        const body = JSON.stringify({
            email: $config.username,
            password: $config.password,
        })
        const { data } = await $fetch.post(`${SITE}/api/auth/v2board`, body, {
            headers: {
                'User-Agent': UA,
                'Content-Type': 'application/json',
                Referer: SITE + '/',
                Origin: SITE,
            },
        })
        const json = parseJsonSafe(data)
        if (json && json.success && json.userToken) {
            $cache.set('eshow_user_token', json.userToken)
            return json.userToken
        }
        $utils.toastError('登录失败: ' + (json?.message || '返回异常'))
    } catch (e) {
        $utils.toastError('登录请求异常: ' + String(e))
    }
    return ''
}

// 解析 SSE 流式返回数据
function parseSSE(rawText) {
    const items = []
    const lines = String(rawText || '').split('\n')
    for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const jsonStr = line.slice(5).trim()
        if (!jsonStr || jsonStr === '{}') continue
        try {
            const arr = JSON.parse(jsonStr)
            if (Array.isArray(arr)) items.push(...arr)
        } catch (e) {}
    }
    return items
}

// 调用聚合搜索接口
async function queryAggregateSearch(keyword, original = '') {
    let token = await getToken()
    if (!token) return []

    const buildUrl = (tk) => {
        let u = `${SITE}/api/search?wd=${encodeURIComponent(keyword)}&stream=true&fix=1&token=${encodeURIComponent(tk)}`
        if (original && original !== keyword) {
            u += `&original=${encodeURIComponent(original)}`
        }
        return u
    }

    const searchHeaders = {
        'User-Agent': UA,
        Accept: 'text/event-stream',
        Referer: SITE + '/',
        Origin: SITE,
    }

    let res = await $fetch.get(buildUrl(token), { headers: searchHeaders })
    let rawItems = parseSSE(res.data)

    if (rawItems.length === 0) {
        token = await getToken(true)
        if (token) {
            res = await $fetch.get(buildUrl(token), { headers: searchHeaders })
            rawItems = parseSSE(res.data)
        }
    }
    return rawItems.filter((item) => item.vod_play_url && item.vod_play_url.includes('.m3u8'))
}

// 提取 m3u8 播放线路与剧集
function extractGroupsFromItem(item) {
    const fromList = String(item.vod_play_from || '').split('$$$')
    const urlGroups = String(item.vod_play_url || '').split('$$$')
    const siteName = item.site_name || '默认'
    const groups = []

    urlGroups.forEach((groupStr, idx) => {
        const tracks = []
        for (const ep of groupStr.split('#')) {
            if (!ep || !ep.includes('$')) continue
            const [name, url] = ep.split('$')
            if (url && url.includes('.m3u8')) {
                tracks.push({
                    name: name.trim(),
                    pan: '',
                    ext: { url: url.trim() },
                })
            }
        }
        if (tracks.length > 0) {
            const lineTag = fromList[idx] ? `${siteName}-${fromList[idx]}` : `${siteName}-线路${idx + 1}`
            const title = item.vod_name ? `${lineTag} (${item.vod_name})` : lineTag
            groups.push({ title, tracks })
        }
    })
    return groups
}

// ==================== XPTV 核心函数 ====================

async function getConfig() {
    return jsonify(appConfig)
}

async function getCards(ext) {
    ext = argsify(ext)
    const cards = []
    const page = ext.page || 1
    const url = `${SITE}/api/tmdb-proxy?path=${encodeURIComponent(ext.path)}&${ext.query}&include_adult=false&without_keywords=${FILTER_KW}&page=${page}`

    try {
        const { data } = await $fetch.get(url, { headers })
        const json = parseJsonSafe(data)

        if (!json || !Array.isArray(json.results)) {
            $print('getCards 原始返回: ' + String(data).slice(0, 200))
            $utils.toastError('列表加载失败，请检查网络或代理')
            return jsonify({ list: [] })
        }

        for (const item of json.results) {
            const name = item.name || item.title || ''
            if (!name) continue
            const score = item.vote_average ? `${Number(item.vote_average).toFixed(1)}分` : ''
            const year = (item.first_air_date || item.release_date || '').slice(0, 4)

            cards.push({
                vod_id: `tmdb_${item.id}`,
                vod_name: name,
                vod_pic: item.poster_path ? `${TMDB_IMG}${item.poster_path}` : '',
                vod_remarks: [score, year].filter(Boolean).join(' · '),
                ext: {
                    from: 'tmdb',
                    wd: name,
                    original: item.original_name || item.original_title || '',
                },
            })
        }
    } catch (e) {
        $utils.toastError('列表请求异常: ' + String(e))
    }

    return jsonify({ list: cards })
}

async function getTracks(ext) {
    ext = argsify(ext)
    let groups = []

    try {
        if (ext.from === 'search' && ext.playUrl) {
            groups = extractGroupsFromItem({
                vod_play_from: ext.playFrom,
                vod_play_url: ext.playUrl,
                site_name: ext.siteName,
                vod_name: '',
            })
            return jsonify({ list: groups })
        }

        const rawItems = await queryAggregateSearch(ext.wd, ext.original)
        for (const item of rawItems) {
            groups.push(...extractGroupsFromItem(item))
        }
    } catch (e) {
        $utils.toastError('获取剧集异常: ' + String(e))
    }

    return jsonify({ list: groups })
}

async function getPlayinfo(ext) {
    ext = argsify(ext)
    return jsonify({
        urls: ext.url ? [ext.url] : [],
        headers: [{ 'User-Agent': UA }],
    })
}

async function search(ext) {
    ext = argsify(ext)
    const keyword = ext.text || ext.wd || ''
    if (!keyword) return jsonify({ list: [] })

    const cards = []
    try {
        const rawItems = await queryAggregateSearch(keyword)
        for (const item of rawItems) {
            cards.push({
                vod_id: `${item.site_key || 'site'}_${item.vod_id}`,
                vod_name: item.vod_name || '未知片名',
                vod_pic: item.vod_pic || '',
                vod_remarks: `${item.site_name ? `[${item.site_name}] ` : ''}${item.vod_remarks || ''}`.trim(),
                ext: {
                    from: 'search',
                    playFrom: item.vod_play_from || '',
                    playUrl: item.vod_play_url || '',
                    siteName: item.site_name || '默认',
                    vodName: item.vod_name || '',
                },
            })
        }
    } catch (e) {
        $utils.toastError('搜索异常: ' + String(e))
    }

    return jsonify({ list: cards })
}
