import base64
import json

t1 = "kpGlkfXNAAaRynuKscpC8qEAng4-dcs7AEABEArZ1MVv1FKlkZqBavR9bV0r_BV_zDMWyCTT4bh3Sfqltw6oKsE6Oc-xz9thu5hRd-L45cnFGJn6BKOj4yK7AgAAAhRSAAAAJWgBB34ARCLro-JP0l6O8KUR9G6AA98NZUkc1MlHVbwaR_5AS24fxW9UJWzfiZ0zxE1dqts0TgU5n4rVBq2567KciZ3CDK1pEbuemQR8s7YydHsAyKt1Ne6Cguj05hbTmUe8d8Ag3AsQd5xm8AFGo1rhzK4aEjZX8cRT58yXKculde0xu-pWqKlZMcZBp-WNVUHLPjiySDjZGwLM51zxeJ5XPW96B8-ixaRYzUr-mTt86GZpiYSy2oA-JH2HkblS__Iw9IkzQh-UaOsdpVibupPQlue5WQa1kuhVtg7y6KMPNZ5H2q2jpuwsJBQvztobbimv4TnvGgaLzH0G5kyfcICcFCSppd1qvdoAnKn-vT2Qz3VqHRjXCwlgmYF4abKe1iUqGQhFdbwgqYd-HMFmj66cA9alLJN9pgbpncaWrbi2Fz3GlTQaPt5Yno6yPpdBYYXX39u2QvKx3w5K8-rKojdzZLrR_i655JjaRr8a7ufzXdI4joV9moZylAlH7qpVOZyuJsz1TqyID8v52yC0u_g_I_P3Zj9LmOH8Oq9zKV42PaeKBTg0BHLh1Pz_A0W6QEFjQw-vp1h5ASfbM0npI5xLN7GcgUvLKtWT2ck-OoG8bH7IKj0bS_nRj1lIbRnCjzF68CzMZp7tDW_lVrd1cMiwGq2mBeC9LtV6WEV2zAbUUbMP8a5e7QHFrXbBMWnRnvZGYk9EZnExaWzbh6LN2VrgLjpan0RwDEZ1X_RKfPXem2ksKYmGVGl4K6ogvTVaW3Cms1ZdYN1s_p5ymmfUJvYGmMjiJVMpmGQsd9px_fiGRlv2QjsWu1oYkqIjedU2hHsLcuH9AombLAkYLJqV3WeuDkqF7KdokUkXycgP5zNfN5bbxs8goBlpHmiBYDyF8dtD2BrYmGX6mh43aOLGkh23dnDdQ0jmwN9hzj5-cqCgdHkLJb5NLhJ3RVU6hH3r0Sp4YAjNtHB7g-TbpzJzEWZbu6ktYKzDHJsJ7UT2_Ptfn-poKSzQEquZgtkkf8Od4e3K-fbahbzcNVlvEKWBdYpmUN8wZoq6fw0vOCr1zL8OC3pATOMq0lB0g9eexJkkwxrjHcE-V0Q7KyLrQegehLRNUfUfvGWLb-SxOf1z9eruBsJBI3M1dCr_cEFY_PMoUfvh7dAhoqI5P3cQtw5nmuos9n6Pz5YdqPQl2c79dLtbImdZ0_elDD3h2wnBzKScr_cR4dhS6z8QTzxGhMnAeguP3iBqZJHoX3aVXN6EO7k3WQE8EmsJpTGJRe7AzRMxHII2lKl7eebLKg1VojmY_V4zif3xviUeSoceKr6n5z8nVqNvI_AZY8EH6YrxhseqUZuSegqW4zOmD2B2mI-GC909AWyD-2O31-Qlp3vkvK1EnsaEiibSa8EhmPgoL3wMsDIGi25pqmmAYrgL_lJsn5OGUWdIMS-MpEgjXHM0YqZt6GwIJERj6VKgZ5yjlUABPO7k2nKBo2VXGZCBxn4i9GVBFiXCzZggCXdXqCGPocDUoHtCe3zFyKL6XvxmFIzzA1t_ZQoPPxMzpTN_-j2MMgHLaejOZdaXaSxWVuI8SvsdAyoizeFRo_ro_AQ2ztb75KH5WGXW1y4STMn9jpc2jJmeIRcfZgIbn1A"
t2 = "k5ClkPTNAAaRynuKscpC8qEAng4-dcs7AEABEArZ1MVv1FKlkZqBavR9bV0r_BV_zDMWyCTT4bh3Sfqltw6oKsE6Oc-xz9thu5hRd-L45cnFGJn6BKOj4yK7AgAAAhRSAAAAIGgBB34ARCLro-JP0l6O8KUR9G6AA98NZUkc1MlHVbwaR_5AS24fxW9UJWzfiZ0zxE1dqts0TgU5n4rVBq2567KciZ3CDK1pEbuemQbPs7YydHsAyKt1Ne6Cguj05hbTmUe8d8Ag3AsQd5xm8AFGo1rhzK4aEjZX8cRT58yXKculde0xu-pWqKlZMcZBp-WNVUHLPjiySDjZGwLM51zxeJ5XPW96B8-ixaRYzUr-mTt86GZpiYSy2oA-JH2HkblS__Iw9IkzQ"

def decode_b64(token):
    # Add padding if necessary
    rem = len(token) % 4
    if rem > 0:
        token += "=" * (4 - rem)
    try:
        return base64.urlsafe_b64decode(token)
    except Exception as e:
        return f"Error: {e}"

d1 = decode_b64(t1)
d2 = decode_b64(t2)

print("Decoded length t1:", len(d1) if isinstance(d1, bytes) else d1)
print("Decoded length t2:", len(d2) if isinstance(d2, bytes) else d2)

if isinstance(d1, bytes):
    print("t1 hex prefix:", d1[:30].hex())
    # print string representation of readable chars
    print("t1 print chars:", "".join(chr(b) if 32 <= b < 127 else "." for b in d1[:200]))

if isinstance(d2, bytes):
    print("t2 hex prefix:", d2[:30].hex())
    print("t2 print chars:", "".join(chr(b) if 32 <= b < 127 else "." for b in d2[:200]))
