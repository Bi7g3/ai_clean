using System.Text;
using System.Text.Json;
using CleanArchitecture.Application.Common.Interfaces;
using MediatR;
using Microsoft.Extensions.Caching.Distributed;

namespace CleanArchitecture.Application.Common.Behaviours;

public class CachingBehaviour<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse>
    where TRequest : notnull
{
    private readonly IDistributedCache _cache;

    public CachingBehaviour(IDistributedCache cache)
    {
        _cache = cache;
    }

    public async Task<TResponse> Handle(TRequest request, RequestHandlerDelegate<TResponse> next, CancellationToken cancellationToken)
    {
        if (request is not ICacheableQuery<TResponse> cacheable)
            return await next();

        var cached = await _cache.GetAsync(cacheable.CacheKey, cancellationToken);
        if (cached is not null)
            return JsonSerializer.Deserialize<TResponse>(Encoding.UTF8.GetString(cached))!;

        var response = await next();

        var serialized = JsonSerializer.SerializeToUtf8Bytes(response);
        await _cache.SetAsync(cacheable.CacheKey, serialized, new DistributedCacheEntryOptions
        {
            SlidingExpiration = TimeSpan.FromMinutes(5)
        }, cancellationToken);

        return response;
    }
}
