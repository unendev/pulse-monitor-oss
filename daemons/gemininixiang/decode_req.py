import urllib.parse
import json

# The snippet captured by the subagent
raw_body = "f.req=%5Bnull%2C%22%5B%5B%5C%22describe%20this%20image%5C%22%2C0%2Cnull%2C%5B%5B%5B%5C%22%2Fcontrib_service%2Fttl_1d%2Few3t6u2v2shv3f2mm25gdajpjqxfdj1779631787_AfXU2NY3PXW3bRTTcBkrynHDC1rVnBXj6rhpsWTk8zqN-QnNevXLrZ0maqI-%5C%22%2C1%2Cnull%2C%5C%22image%2Fjpeg%5C%22%5D%2C%5C%22a.jpg%5C%22%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C%5B0%5D%5D%5D%2Cnull%2Cnull%2C0%5D%2C%5B%5C%22zh-CN%5C%22%5D%2C%5B%5C%22%5C%22%2C%5C%22%5C%22%2C%5C%22%5C%22%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C%5C%22%5C%22%5D%2C%5C%22!kpGlkfXNAAaRynuKscpC8qEAng4-dcs7AEABEArZ1MVv1FKlkZqBavR9bV0r_BV_zDMWyCTT4bh3Sfqltw6oKsE6Oc-xz9thu5hRd-L45cnFGJn6BKOj4yK7AgAAAhRSAAAAJWgBB34ARCLro-JP0l6O8KUR9G6AA98NZUkc1MlHVbwaR_5AS24fxW9UJWzfiZ0zxE1dqts0TgU5n4rVBq2567KciZ3CDK1pEbuemQR8s7YydHsAyKt1Ne6Cguj05hbTmUe8d8Ag3AsQd5xm8AFGo1rhzK4aEjZX8cRT58yXKculde0xu-pWqKlZMcZBp-WNVUHLPjiySDjZGwLM51zxeJ5XPW96B8-ixaRYzUr-mTt86GZpiYSy2oA-JH2HkblS__Iw9IkzQh-UaOsdpVibupPQlue5WQa1kuhVtg7y6KMPNZ5H2q2jpuwsJBQvztobbimv4TnvGgaLzH0G5kyfcICcFCSppd1qvdoAnKn-vT2Qz3VqHRjXCwlgmYF4abKe1iUqGQhFdbwgqYd-HMFmj66cA9alLJN9pgbpncaWrbi2Fz3GlTQaPt5Yno6yPpdBYYXX39u2QvKx3w5K8-rKojdzZLrR_i655JjaRr8a7ufzXdI4joV9moZylAlH7qpVOZyuJsz1TqyID8v52yC0u_g_I_P3Zj9LmOH8Oq9zKV42PaeKBTg0BHLh1Pz_A0W6QEFjQw-vp1h5ASfbM0npI5xLN7GcgUvLKtWT2ck-OoG8bH7IKj0bS_nRj1lIbRnCjzF68CzMZp7tDW_lVrd1cMiwGq2mBeC9LtV6WEV2zAbUUbMP8a5e7QHFrXbBMWnRnvZGYk9EZnExaWzbh6LN2VrgLjpan0RwDEZ1X_RKfPXem2ksKYmGVGl4K6ogvTVaW3Cms1ZdYN1s_p5ymmfUJvYGmMjiJVMpmGQsd9px_fiGRlv2QjsWu1oYkqIjedU2hHsLcuH9AombLAkYLJqV3WeuDkqF7KdokUkXycgP5zNfN5bbxs8goBlpHmiBYDyF8dtD2BrYmGX6mh43aOLGkh23dnDdQ0jmwN9hzj5-cqCgdHkLJb5NLhJ3RVU6hH3r0Sp4YAjNtHB7g-TbpzJzEWZbu6ktYKzDHJsJ7UT2_Ptfn-poKSzQEquZgtkkf8Od4e3K-fbahbzcNVlvEKWBdYpmUN8wZoq6fw0vOCr1zL8OC3pATOMq0lB0g9eexJkkwxrjHcE-V0Q7KyLrQegehLRNUfUfvGWLb-SxOf1z9eruBsJBI3M1dCr_cEFY_PMoUfvh7dAhoqI5P3cQtw5nmuos9n6Pz5YdqPQl2c79dLtbImdZ0_elDD3h2wnBzKScr_cR4dhS6z8QTzxGhMnAeguP3iBqZJHoX3aVXN6EO7k3WQE8EmsJpTGJRe7AzRMxHII2lKl7eebLKg1VojmY_V4zif3xviUeSoceKr6n5z8nVqNvI_AZY8EH6YrxhseqUZuSegqW4zOmD2B2mI-GC909AWyD-2O31-Qlp3vkvK1EnsaEiibSa8EhmPgoL3wMsDIGi25pqmmAYrgL_lJsn5OGUWdIMS-MpEgjXHM0YqZt6GwIJERj6VKgZ5yjlUABPO7k2nKBo2VXGZCBxn4i9GVBFiXCzZggCXdXqCGPocDUoHtCe3zFyKL6XvxmFIzzA1t_ZQoPPxMzpTN_-j2MMgHLaejOZdaXaSxWVuI8SvsdAyoizeFRo_ro_AQ2ztb75KH5WGXW1y4STMn9jpc2jJmeIRcfZgIbn1A%5C%22%2C%5C%2226dadc3104467f0c5124e835194f9adf%5C%22%2Cnull%2C%5B1%5D%2C1%2Cnull%2Cnull%2C1%2C0%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C%5B%5B0%5D%5D%2C0%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C1%2Cnull%2Cnull%2C%5B4%5D%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C%5B1%5D%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C0%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C%5C%22615DC59D-4C13-4CBC-984E-0914553A1DAA%5C%22%2Cnull%2C%5B%5D%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C2%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2Cnull%2C1%2C1%5D%22%5D&at=AOOh0PElUtnHHcgIMCjvbtlN94ZB%3A1779631769180"

# Decode URL encoding
decoded_body = urllib.parse.unquote(raw_body)
# Get f.req
req_part = decoded_body.split("f.req=")[1].split("&at=")[0]
# Parse outer JSON
outer_json = json.loads(req_part)
# Parse inner JSON
inner_json = json.loads(outer_json[1])

with open("decoded_req.json", "w", encoding="utf-8") as out:
    json.dump(inner_json, out, indent=2, ensure_ascii=False)

print("Decoded JSON successfully saved to decoded_req.json")
