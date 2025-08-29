from duckduckgo_search import DDGS

dorks = [
    'inurl:.ai/pricing intext:basic',
    'inurl:.ai/pricing intext:pro',
    'inurl:.ai/pricing intext:unlimited',
    'inurl:.ai/pricing intext:Trial',
    'inurl:.ai/plans intext:basic',
    'inurl:.ai/plans intext:pro',
    'inurl:.ai/plans intext:trial',
    'inurl:.ai/plans intext:unlimited'
]

with DDGS() as ddgs:
    for dork in dorks:
        print(f'\nHasil untuk dork: {dork}')
        for r in ddgs.text(dork, region='wt-wt', safesearch='off', max_results=10):
            print(r['href'])
